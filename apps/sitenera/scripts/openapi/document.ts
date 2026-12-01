import type { AnySchema } from "@platform/schema/index.ts";
import type { Catalog, CatalogRoute } from "./catalog.ts";
import type { SuccessRecord } from "./registry.ts";
import { isSchema, objectShape, provenExample, schemaToJson } from "./json-schema.ts";
import { buildOverview, overviewMarkdown } from "./overview.ts";

type Json = Record<string, unknown>;

const transportErrors = [
  { status: "403", code: "origin_forbidden" },
  { status: "404", code: "route_not_found" },
  { status: "405", code: "method_not_allowed" },
  { status: "413", code: "input_too_large" },
  { status: "415", code: "unsupported_media_type" },
  { status: "500", code: "internal_error" },
] as const;

export function buildDocument(catalog: Catalog, input: Readonly<{ module?: string; server: string }>) {
  const routes = catalog.routes.filter((route) => !input.module || route.mate.module === input.module);
  const unbound = catalog.unbound.filter((item) => !input.module || item.module === input.module);
  const paths: Record<string, Json> = {};
  for (const route of routes) {
    const path = paths[route.httpPath] ?? {};
    path[route.mate.method.toLowerCase()] = operation(route);
    paths[route.httpPath] = path;
  }
  const schemas: Record<string, Json> = {};
  for (const item of unbound) {
    if (!isSchema(item.schema)) continue;
    schemas[componentName(`${item.module}.${item.key}`)] = schemaToJson(item.schema);
  }
  const overview = buildOverview(catalog, input.module);
  const counts = new Map(overview.index.map((item) => [item.name, item]));
  return {
    openapi: "3.1.0",
    info: {
      title: input.module ? `Sitenera ${input.module}` : "Sitenera",
      "x-logo": { url: "/sitenera.svg", altText: "Sitenera" },
      version: "0.0.1",
      description: overviewMarkdown(overview),
    },
    servers: [{ url: input.server }],
    tags: [...new Set(routes.map((route) => route.mate.module))].sort().map((name) => {
      const item = counts.get(name);
      return item ? { name, description: `${item.routes} routes. ${item.withSchema} include a request schema. ${item.auth} require auth.` } : { name };
    }),
    paths,
    components: {
      schemas,
      securitySchemes: {
        cookie: {
          type: "apiKey",
          in: "header",
          name: "x-openapi-cookie",
          description: "Cookie header value. The browser cannot set Cookie, so the proxy copies this header onto the upstream request.",
        },
        bearer: { type: "http", scheme: "bearer" },
      },
    },
  };
}

function operation(route: CatalogRoute): Json {
  const query = route.schemas.filter((item) => item.part === "query" && isSchema(item.schema));
  const body = route.schemas.find((item) => item.part === "body" && isSchema(item.schema));
  const files = route.schemas.find((item) => item.part === "files" && isSchema(item.schema));
  const parameters = [
    ...query.flatMap((item) => queryParameters(item.schema as AnySchema)),
    ...route.requestHeaders.map((header) => ({
      name: header.name,
      in: "header",
      required: header.required,
      schema: { type: "string" },
    })),
  ];
  const requestBody = bodySchema(body?.schema as AnySchema | undefined, files?.schema as AnySchema | undefined, route.rawBody);
  const responses: Record<string, Json> = successResponses(route.successes, route.headers);
  const failuresByStatus = new Map<string, string[]>();
  const runtimeStatuses = new Set<string>();
  for (const failure of route.failures) {
    if (failure.status < 400) continue;
    if (!failure.code) {
      runtimeStatuses.add(String(failure.status));
      continue;
    }
    const status = String(failure.status);
    const codes = failuresByStatus.get(status) ?? [];
    codes.push(failure.code);
    failuresByStatus.set(status, codes);
  }
  const invalidInput = [...new Set(["invalid_input", ...(failuresByStatus.get("400") ?? [])])];
  responses["400"] = {
    description: responseDescription(invalidInput, runtimeStatuses.has("400")),
    content: { "application/json": { schema: badRequestSchema(invalidInput, route.failures) } },
    ...errorHeaderObject(route.failures, "400"),
  };
  failuresByStatus.delete("400");
  const statuses = new Set<string>([...transportErrors.map((error) => error.status), ...failuresByStatus.keys(), ...runtimeStatuses]);
  for (const status of statuses) {
    if (status === "400") continue;
    const codes = [...new Set([
      ...transportErrors.filter((error) => error.status === status).map((error) => error.code),
      ...(failuresByStatus.get(status) ?? []),
    ])];
    responses[status] = {
      description: responseDescription(codes, runtimeStatuses.has(status)),
      content: { "application/json": { schema: statusErrorSchema(status, codes, route.failures) } },
      ...errorHeaderObject(route.failures, status),
    };
  }
  const auth = route.middlewares.some((name) => name.endsWith("-auth"));
  const runtime = route.failures.some((failure) => failure.dynamic && !failure.code);
  return {
    operationId: `${route.mate.method.toLowerCase()}_${route.mate.name.replaceAll(".", "_")}`,
    tags: [route.mate.module],
    description: [
      `Route ${route.mate.name}`,
      route.middlewares.length ? `Middleware: ${route.middlewares.join(", ")}` : "",
      runtime ? "ctx.fail uses a runtime-computed code." : "",
      route.successes.some((success) => success.dynamicStatus) ? "Success status is runtime-computed." : "",
    ]
      .filter(Boolean)
      .join("\n"),
    ...(parameters.length ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    ...(auth ? { security: [{ cookie: [] }, { bearer: [] }] } : {}),
    responses,
  };
}

function successResponses(successes: readonly SuccessRecord[], headers: CatalogRoute["headers"]) {
  const records = successes.filter((success) => !success.dynamicStatus && success.status >= 200 && success.status < 400);
  const responses: Record<string, Json> = {};
  for (const success of records) {
    const key = String(success.status);
    const current = responses[key] ?? { notes: [], content: {} as Record<string, Json>, dataSchemas: [] as (Json | null)[] };
    const notes = current.notes as string[];
    const content = current.content as Record<string, Json>;
    if (success.kind === "json") {
      (current.dataSchemas as (Json | null)[]).push(success.data ?? null);
    } else if (success.kind === "empty") {
      notes.push("Empty response.");
    } else if (success.kind === "redirect") {
      notes.push("Redirect.");
    } else {
      const label = success.kind === "stream" ? "Event stream" : success.kind === "file" ? "File response" : "Text response";
      if (success.contentType) {
        content[success.contentType] = {
          schema: success.kind === "file" ? { type: "string", format: "binary" } : { type: "string" },
        };
        notes.push(`${label}: ${success.contentType}.`);
      }
      if (success.dynamicContentType || !success.contentType) notes.push(`${label}. Content type is runtime-computed.`);
    }
    responses[key] = current;
  }
  return Object.fromEntries(Object.entries(responses).map(([status, value]) => {
    const notes = [...new Set(value.notes as string[])];
    const content = value.content as Record<string, Json>;
    const dataSchemas = value.dataSchemas as (Json | null)[];
    if (dataSchemas.length) {
      const declared = dataSchemas.every((schema) => schema);
      const unique = [...new Map(dataSchemas.flatMap((schema) => schema ? [[JSON.stringify(schema), schema] as const] : [])).values()];
      const data = declared && unique.length === 1 ? unique[0] ?? {} : declared ? { oneOf: unique } : {};
      content["application/json"] = { schema: envelope(publishSchema(data)) };
      notes.push(declared ? "JSON envelope." : "JSON envelope. The data field has no declared schema.");
    }
    return [status, {
      description: notes.join(" "),
      ...(Object.keys(content).length ? { content } : {}),
      ...(headers.length ? { headers: Object.fromEntries(headers.map((header) => [header.name, { schema: { const: header.value } }])) } : {}),
    }];
  }));
}

function queryParameters(schema: AnySchema) {
  const json = schemaToJson(schema);
  const properties = json.properties as Record<string, Json> | undefined;
  if (json.type !== "object" || !properties) return [];
  const required = new Set((json.required as string[] | undefined) ?? []);
  const shape = objectShape(schema);
  return Object.entries(properties).map(([name, property]) => {
    const field = shape?.[name];
    const example = field ? provenExample(field) : undefined;
    return {
      name,
      in: "query",
      required: required.has(name),
      schema: property,
      ...(example !== undefined ? { example } : {}),
    };
  });
}

function bodySchema(body: AnySchema | undefined, files: AnySchema | undefined, rawBody: boolean) {
  const content: Record<string, Json> = {};
  if (body) {
    const schema = schemaToJson(body);
    const example = provenExample(body);
    content["application/json"] = example === undefined ? { schema } : { schema, example };
  }
  if (files) content["multipart/form-data"] = { schema: schemaToJson(files) };
  if (rawBody) content["application/octet-stream"] = { schema: { type: "string", format: "binary" } };
  if (!Object.keys(content).length) return undefined;
  return { required: true, content };
}

function publishSchema(schema: Json): Json {
  return dropUndefined(schema) ?? {};
}

function dropUndefined(schema: Json | undefined): Json | undefined {
  if (!schema) return undefined;
  if (schema.type === "undefined") return undefined;
  const next: Json = { ...schema };
  if (Array.isArray(schema.oneOf)) {
    const parts = schema.oneOf.flatMap((item) => {
      const kept = dropUndefined(item as Json);
      return kept ? [kept] : [];
    });
    if (!parts.length) return undefined;
    if (parts.length === 1) return parts[0];
    const acceptsEmptyArray = parts.filter((item) => item.type === "array" && (item.minItems === undefined || item.minItems === 0));
    if (acceptsEmptyArray.length > 1) {
      delete next.oneOf;
      next.anyOf = parts;
    } else {
      next.oneOf = parts;
    }
  }
  if (next.type === "object" && next.properties && typeof next.properties === "object") {
    const properties: Record<string, Json> = {};
    const hidden = new Set<string>();
    for (const [key, value] of Object.entries(next.properties as Record<string, Json>)) {
      if (includesUndefined(value)) hidden.add(key);
      const kept = dropUndefined(value);
      if (!kept) continue;
      properties[key] = kept;
    }
    next.properties = properties;
    if (Array.isArray(next.required)) {
      const required = next.required.filter((key) => typeof key === "string" && !hidden.has(key) && Object.hasOwn(properties, key));
      if (required.length) next.required = required;
      else delete next.required;
    }
  }
  if (next.items && typeof next.items === "object" && !Array.isArray(next.items)) {
    const items = dropUndefined(next.items as Json);
    if (items) next.items = items;
  }
  if (Array.isArray(next.prefixItems)) next.prefixItems = next.prefixItems.map((item) => dropUndefined(item as Json) ?? {});
  if (next.additionalProperties && typeof next.additionalProperties === "object") {
    const extra = dropUndefined(next.additionalProperties as Json);
    if (extra) next.additionalProperties = extra;
  }
  return next;
}

function includesUndefined(schema: Json | undefined): boolean {
  if (!schema) return false;
  if (schema.type === "undefined") return true;
  return Array.isArray(schema.oneOf) && schema.oneOf.some((item) => includesUndefined(item as Json));
}

function envelope(data: Json): Json {
  return {
    type: "object",
    required: ["data", "error", "meta"],
    properties: {
      data,
      error: { type: "null" },
      meta: { type: "object", required: ["requestId"], properties: { requestId: { type: "string" } } },
    },
  };
}

function responseDescription(codes: readonly string[], runtime: boolean) {
  return [codes.join(", "), runtime ? "runtime-computed code" : ""].filter(Boolean).join("; ");
}

function codeSchema(codes: readonly string[]): Json {
  if (codes.length === 1) return { const: codes[0] };
  if (codes.length > 1) return { enum: codes };
  return { type: "string" };
}

function statusErrorSchema(status: string, codes: readonly string[], failures: CatalogRoute["failures"]): Json {
  const shared = detailsOption(failures, status);
  if (shared) return errorEnvelope(codes, shared);
  const detailed = codes.flatMap((code) => {
    const details = detailsOption(failures, status, code);
    return details ? [{ code, details }] : [];
  });
  if (!detailed.length) return errorEnvelope(codes);
  const plain = codes.filter((code) => !detailed.some((item) => item.code === code));
  return {
    oneOf: [
      ...(plain.length ? [errorEnvelope(plain)] : []),
      ...detailed.map((item) => errorEnvelope([item.code], item.details)),
    ],
  };
}

function badRequestSchema(codes: readonly string[], failures: CatalogRoute["failures"]): Json {
  const validation = errorEnvelope(["invalid_input"], { schema: validationDetails(), required: true });
  const business = codes.filter((code) => code !== "invalid_input");
  if (!business.length) return validation;
  return { oneOf: [validation, ...business.map((code) => errorEnvelope([code], detailsOption(failures, "400", code)))] };
}

function validationDetails(): Json {
  return {
    type: "object",
    required: ["part", "issues"],
    properties: {
      part: { enum: ["query", "body", "files"] },
      issues: {
        type: "array",
        items: {
          type: "object",
          required: ["path", "code", "message"],
          properties: { path: { type: "string" }, code: { type: "string" }, message: { type: "string" } },
        },
      },
    },
  };
}

function detailsOption(failures: CatalogRoute["failures"], status: string, code?: string) {
  if (code === undefined && transportErrors.some((error) => error.status === status)) return undefined;
  const relevant = failures.filter((failure) => String(failure.status) === status && (code === undefined || failure.code === code));
  const described = relevant.filter((failure) => failure.detailFields?.length);
  if (!described.length || (code === undefined && described.length !== relevant.length)) return undefined;
  const keys = [...new Set(described.flatMap((failure) => failure.detailFields?.map((field) => field.key) ?? []))];
  const requiredKeys = keys.filter((key) => described.every((failure) => failure.detailFields?.some((field) => field.key === key)));
  const fields = Object.fromEntries(keys.map((key) => {
    const schemas = described.flatMap((failure) => failure.detailFields?.filter((field) => field.key === key).map((field) => JSON.stringify(field.schema)) ?? []);
    const schema = new Set(schemas).size === 1 ? JSON.parse(schemas[0] ?? "{}") as Json : {};
    return [key, schema];
  }));
  return {
    required: described.length === relevant.length && relevant.every((failure) => failure.detailsRequired),
    schema: {
      type: "object",
      ...(requiredKeys.length ? { required: requiredKeys } : {}),
      properties: fields,
      ...(described.every((failure) => failure.detailsExact) ? { additionalProperties: false } : {}),
    },
  };
}

function errorHeaderObject(failures: CatalogRoute["failures"], status: string) {
  if (transportErrors.some((error) => error.status === status)) return {};
  const relevant = failures.filter((failure) => String(failure.status) === status);
  const names = [...new Set(relevant.flatMap((failure) => failure.responseHeaders?.map((header) => header.name) ?? []))];
  if (!names.length) return {};
  return {
    headers: Object.fromEntries(names.map((name) => {
      const rows = relevant.map((failure) => failure.responseHeaders?.find((header) => header.name === name));
      const required = rows.every((row) => row);
      const values = [...new Set(rows.flatMap((row) => row?.value ? [row.value] : []))];
      const schema: Json = { type: "string", ...(required && values.length === 1 && rows.every((row) => row?.value) ? { const: values[0] } : {}) };
      return [name, { required, schema }];
    })),
  };
}

function errorEnvelope(codes: readonly string[], details?: { schema: Json; required: boolean }): Json {
  return {
    type: "object",
    required: ["data", "error", "meta"],
    properties: {
      data: { type: "null" },
      error: {
        type: "object",
        required: ["code", "message", ...(details?.required ? ["details"] : [])],
        properties: {
          code: codeSchema(codes),
          message: { type: "string" },
          ...(details ? { details: details.schema } : {}),
        },
      },
      meta: { type: "object", required: ["requestId"], properties: { requestId: { type: "string" } } },
    },
  };
}

function componentName(value: string) {
  return value.replace(/[^A-Za-z0-9_.-]/g, "_");
}
