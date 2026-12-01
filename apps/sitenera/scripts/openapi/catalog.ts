import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installHook } from "./install-hook.ts";
import { isSchema, schemaToJson } from "./json-schema.ts";
import { resolveRouteModuleEntry } from "./mock-module.ts";
import {
  composedMiddlewares,
  routeRecords,
  setScopeMiddlewares,
  stubbedUrls,
  type FailureRecord,
  type ParameterRecord,
  type RouteRecord,
} from "./registry.ts";
import { inlineValidatorModule, readHandler, readMiddlewareFailures, readMiddlewareHeaders, readScopeMiddlewares, uniqueRequestHeaders } from "./source.ts";

export type CatalogRoute = RouteRecord & Readonly<{
  httpPath: string;
  middlewares: readonly string[];
  schemas: readonly ResolvedParameter[];
}>;

export type ResolvedParameter = ParameterRecord & Readonly<{ schema: unknown }>;

export type UnboundSchema = Readonly<{ module: string; key: string; schema: unknown }>;

export type Catalog = Readonly<{
  routes: readonly CatalogRoute[];
  unbound: readonly UnboundSchema[];
  stubs: readonly string[];
}>;

const modules = new Map<string, Promise<Record<string, unknown>>>();
let loading: Promise<Catalog> | undefined;

export function loadCatalog() {
  if (!loading) {
    const inlineDirectory = mkdtempSync(join(tmpdir(), "sitenera-openapi-"));
    loading = load(inlineDirectory).finally(() => rmSync(inlineDirectory, { recursive: true, force: true }));
  }
  return loading;
}

async function load(inlineDirectory: string): Promise<Catalog> {
  installHook();
  setScopeMiddlewares(readScopeMiddlewares());
  const { appRouteModules } = await import("@service/app/route-modules.ts");
  for (const entry of appRouteModules) await resolveRouteModuleEntry(entry);
  const schemas = new Map<string, Map<string, unknown>>();
  for (const record of routeRecords()) {
    const { parameters } = readHandler(record.routeFile, record.handlerName, undefined, true);
    const parsedProperties = new Map<string, Record<string, unknown>>();
    for (const parameter of parameters) {
      const found = await schemaAt(parameter.bindingFile, parameter.binding, parameter.key, inlineDirectory);
      if (!found) continue;
      const bucket = schemas.get(parameter.bindingFile) ?? new Map<string, unknown>();
      bucket.set(`${parameter.binding}.${parameter.key}`, found);
      schemas.set(parameter.bindingFile, bucket);
      const properties = schemaToJson(found).properties;
      if (!parameter.local || !parameter.owner || !properties || typeof properties !== "object") continue;
      for (const [name, property] of Object.entries(properties as Record<string, Record<string, unknown>>)) {
        if (property && typeof property === "object" && Object.keys(property).length) parsedProperties.set(`${parameter.owner}:${parameter.local}.${name}`, property);
      }
    }
    const facts = readHandler(record.routeFile, record.handlerName, parsedProperties.size ? parsedProperties : undefined);
    record.parameters = [...facts.parameters];
    record.failures = uniqueFailures(facts.failures);
    record.successes = [...facts.successes];
    record.headers = [...facts.headers];
    record.requestHeaders = [...facts.requestHeaders];
  }
  const routeFiles = [...new Set(routeRecords().map((record) => fileURLToPath(record.routeFile)))];
  const routes = routeRecords().map((record) => {
    const middlewares = composedMiddlewares(record);
    return {
      ...record,
      failures: uniqueFailures([...record.failures, ...middlewares.flatMap((name) => readMiddlewareFailures(name, routeFiles))]),
      requestHeaders: uniqueRequestHeaders([...record.requestHeaders, ...middlewares.flatMap((name) => readMiddlewareHeaders(name, routeFiles))]),
      httpPath: `/_${record.mate.path}`,
      middlewares,
      schemas: record.parameters.flatMap((parameter) => {
        const schema = schemas.get(parameter.bindingFile)?.get(`${parameter.binding}.${parameter.key}`);
        return schema ? [{ ...parameter, schema }] : [];
      }),
    };
  });
  const used = new Set(routes.flatMap((route) => route.schemas.map((item) => `${item.bindingFile}#${item.binding}.${item.key}`)));
  const unbound: UnboundSchema[] = [];
  const directoryModules = new Map<string, Set<string>>();
  for (const route of routes) {
    const directory = dirname(fileURLToPath(route.routeFile));
    const modulesInDirectory = directoryModules.get(directory) ?? new Set<string>();
    modulesInDirectory.add(route.mate.module);
    directoryModules.set(directory, modulesInDirectory);
  }
  for (const [directory, modulesInDirectory] of directoryModules) {
    const validator = `${directory}/validator.ts`;
    if (!existsSync(validator)) continue;
    const namespace = await loadModule(validator, inlineDirectory);
    for (const [binding, value] of Object.entries(namespace)) {
      if (!value || typeof value !== "object" || isSchema(value)) continue;
      for (const [key, schema] of Object.entries(value)) {
        if (!isSchema(schema) || used.has(`${validator}#${binding}.${key}`)) continue;
        for (const module of modulesInDirectory) unbound.push({ module, key: `${binding}.${key}`, schema });
      }
    }
  }
  return { routes, unbound, stubs: stubbedUrls() };
}

async function schemaAt(file: string, binding: string, key: string, inlineDirectory: string) {
  const namespace = await loadModule(file, inlineDirectory);
  if (binding === key && isSchema(namespace[binding])) return namespace[binding];
  const record = namespace[binding] as Record<string, unknown> | undefined;
  const schema = record?.[key];
  return isSchema(schema) ? schema : undefined;
}

async function loadModule(file: string, inlineDirectory: string) {
  const cached = modules.get(file);
  if (cached) return cached;
  const pending = loadModuleSource(file, inlineDirectory, modules.size);
  modules.set(file, pending);
  return pending;
}

async function loadModuleSource(file: string, inlineDirectory: string, index: number) {
  if (file.endsWith("/validator.ts")) return import(pathToFileURL(file).href) as Promise<Record<string, unknown>>;
  const source = inlineValidatorModule(file);
  if (!source) return {};
  const inlineFile = join(inlineDirectory, `${index}.ts`);
  writeFileSync(inlineFile, source);
  return import(pathToFileURL(inlineFile).href) as Promise<Record<string, unknown>>;
}

function uniqueFailures(failures: readonly FailureRecord[]) {
  const seen = new Set<string>();
  return failures.filter((failure) => {
    const headers = (failure.responseHeaders ?? []).map((header) => `${header.name}=${header.value ?? ""}`).sort().join("&");
    const details = `${failure.detailsRequired ? "1" : "0"}:${failure.detailsExact ? "1" : "0"}:${(failure.detailFields ?? []).map((field) => `${field.key}:${JSON.stringify(field.schema)}`).sort().join("&")}`;
    const key = `${failure.status}:${failure.code ?? ""}:${failure.dynamic ? "dynamic" : "fixed"}:${headers}:${details}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
