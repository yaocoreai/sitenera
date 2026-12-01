import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadCatalog, type Catalog, type CatalogRoute } from "./catalog.ts";
import { buildDocument } from "./document.ts";
import { assistantReadOperations } from "../../../../packages/service/features/admin/assistant/api-operations.ts";

type Schema = {
  type?: string;
  format?: string;
  const?: unknown;
  enum?: readonly unknown[];
  oneOf?: readonly Schema[];
  anyOf?: readonly Schema[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  items?: Schema;
  prefixItems?: readonly Schema[];
  additionalProperties?: Schema | boolean;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
};
type Media = Record<string, { schema: Schema }>;
type Operation = {
  operationId: string;
  parameters?: readonly { name: string; in: string; required: boolean; schema: Schema }[];
  requestBody?: { content: Media };
  responses: Record<string, { description: string; content?: Media }>;
};

const publicModules = new Set([
  "admin-session", "admin-profile", "challenge", "config", "enum", "identity", "install", "storage",
]);
const commonErrors = new Set([
  "invalid_input", "origin_forbidden", "route_not_found", "method_not_allowed", "input_too_large",
  "unsupported_media_type", "internal_error", "auth_session_required", "auth_session_invalid",
]);

export const agentContractSnapshot = new URL("../../../admin/src/features/admin/agent/contracts.json", import.meta.url);
export const assistantApiContractSnapshot = new URL("../../../../packages/service/features/admin/assistant/api-contracts.json", import.meta.url);

export function buildAgentContracts(catalog: Catalog) {
  const api = buildDocument(catalog, { server: "/" });
  const routes = new Map(catalog.routes.map((route) => [`${route.mate.method} ${route.httpPath}`, route]));
  const groups = new Map<string, string[]>();
  const assistant = new Map<string, ReturnType<typeof assistantOperation>>();
  for (const [path, methods] of Object.entries(api.paths).sort(([left], [right]) => left.localeCompare(right, "en"))) {
    for (const [method, operation] of Object.entries(methods as Record<string, Operation>)) {
      const route = routes.get(`${method.toUpperCase()} ${path}`)!;
      const { audience, module } = route.mate;
      if (audience !== "admin" && (audience !== "public" || !publicModules.has(module))) continue;
      const group = audience === "admin" ? module : `public/${module}`;
      const contracts = groups.get(group) ?? [];
      const specification = `${route.mate.method} ${route.mate.name}`;
      const exposed = Object.hasOwn(assistantReadOperations, specification);
      if (exposed) {
        assistant.set(specification, assistantOperation(route, operation));
      }
      contracts.push(renderOperation(route, operation, exposed));
      groups.set(group, contracts);
    }
  }
  for (const specification of Object.keys(assistantReadOperations)) {
    if (!assistant.has(specification)) throw new Error(`Undocumented Admin assistant operation: ${specification}`);
  }
  return {
    manuals: JSON.stringify(Object.fromEntries([...groups].sort(([left], [right]) => left.localeCompare(right, "en"))), null, 2) + "\n",
    assistant: JSON.stringify(Object.fromEntries(assistant), null, 2) + "\n",
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const contracts = buildAgentContracts(await loadCatalog());
  saveSnapshot(agentContractSnapshot, contracts.manuals);
  saveSnapshot(assistantApiContractSnapshot, contracts.assistant);
}

function saveSnapshot(snapshot: URL, contents: string) {
  const current = existsSync(snapshot) ? readFileSync(snapshot, "utf8") : undefined;
  if (process.argv.includes("--check")) {
    if (current !== contents) throw new Error(`Admin Agent API contracts are out of date: ${fileURLToPath(snapshot)}`);
  } else if (current !== contents) {
    const directory = mkdtempSync(join(dirname(fileURLToPath(snapshot)), ".contracts-"));
    try {
      const pending = join(directory, "contracts.json");
      writeFileSync(pending, contents);
      renameSync(pending, snapshot);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

function assistantOperation(route: CatalogRoute, operation: Operation) {
  const { method, name, audience } = route.mate;
  const query = operation.parameters ?? [];
  const body = operation.requestBody?.content;
  const success = Object.entries(operation.responses).filter(([status]) => /^2/.test(status));
  if (audience !== "admin" || !["GET", "POST"].includes(method) ||
      route.mate.authOptional === true || !route.middlewares.includes("admin-auth") || route.parameters.length !== route.schemas.length ||
      query.some((parameter) => parameter.in !== "query") ||
      (body && (method === "GET" || Object.keys(body).some((type) => type !== "application/json"))) ||
      (body && body["application/json"]?.schema.type !== "object") ||
      !success.length || success.some(([, response]) => !response.content?.["application/json"]?.schema.properties?.data)) {
    throw new Error(`Unsupported Admin assistant operation: ${method} ${name}`);
  }
  return {
    id: operation.operationId,
    method,
    path: route.httpPath,
    ...(query.length ? { query: {
      type: "object",
      properties: Object.fromEntries(query.map(({ name, schema }) => [name, schema])),
      required: query.filter(({ required }) => required).map(({ name }) => name),
      additionalProperties: false,
    } } : {}),
    ...(body ? { body: body["application/json"]!.schema } : {}),
  };
}

function renderOperation(route: CatalogRoute, operation: Operation, exposed: boolean) {
  const lines = [`### \`${route.mate.method} ${route.httpPath}\``];
  for (const [part, label] of [["query", "Query parameters"], ["header", "Request headers"]] as const) {
    const parameters = operation.parameters?.filter((parameter) => parameter.in === part);
    if (parameters?.length) {
      const fields = parameters.map((parameter) =>
        `${parameter.name}${parameter.required ? "" : "?"}: ${formatSchema(parameter.schema)}`);
      lines.push(`- ${label} \`${fields.join("; ")}\``);
    }
  }
  for (const [type, part] of Object.entries(operation.requestBody?.content ?? {})) {
    lines.push(`- Request body \`${type}\`, \`${formatSchema(part.schema)}\``);
  }
  if (route.parameters.length > route.schemas.length) lines.push("- See the operation guide for request parameters not listed here.");
  else if (lines.length === 1) lines.push("- No additional request parameters.");
  if (exposed) lines.push(`- Available to the built-in assistant as a read-only operation with ID \`${operation.operationId}\`.`);
  const success = Object.entries(operation.responses).filter(([status]) => /^[23]/.test(status));
  for (const [status, response] of success) {
    const media = Object.entries(response.content ?? {});
    if (!media.length) {
      lines.push(`- Response ${status}, ${response.description.startsWith("Empty") ? "Empty body" : response.description.startsWith("Redirect") ? "Redirect" : response.description}.`);
      continue;
    }
    for (const [type, { schema }] of media) {
      const data = schema.properties?.data;
      lines.push(data
        ? `- Response ${status}, JSON \`data\` contains \`${formatSchema(data)}\`.`
        : `- Response ${status}, \`${type}\`, \`${formatSchema(schema)}\`.`);
    }
    if (response.description.includes("Content type is runtime-computed")) lines.push("- The response determines the media type at runtime.");
  }
  const errors = [...new Set(route.failures.filter((failure) => failure.status >= 400).map((failure) => failure.status))].sort((left, right) => left - right).flatMap((status) => {
    const failures = route.failures.filter((failure) => failure.status === status);
    const codes = [...new Set(failures.flatMap(({ code }) => code && !commonErrors.has(code) ? [code] : []))];
    const details = codes.length ? [`\`${codes.join(", ")}\``] : [];
    if (failures.some((failure) => failure.dynamic && !failure.code)) details.push("Error code determined at runtime");
    return details.length ? [`${status} ${details.join("; ")}`] : [];
  });
  if (errors.length) lines.push(`- Application errors ${errors.join(", ")}.`);
  return lines.join("\n");
}

function formatSchema(schema: Schema): string {
  const choices = schema.oneOf ?? schema.anyOf;
  const formatProperties = (properties: Record<string, Schema> | undefined) =>
    Object.entries(properties ?? {}).map(([name, property]) =>
      `${name}${schema.required?.includes(name) ? "" : "?"}: ${formatSchema(property)}`);
  let label: string;
  if (schema.const !== undefined) label = JSON.stringify(schema.const);
  else if (schema.enum) label = schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  else if (choices) label = [...new Set(choices.map(formatSchema))].join(" | ");
  else if (schema.prefixItems) label = `[${schema.prefixItems.map(formatSchema).join(", ")}]`;
  else if (schema.type === "array" || schema.items) label = `Array<${formatSchema(schema.items ?? {})}>`;
  else if (schema.type === "object" || schema.properties) {
    const properties = formatProperties(schema.properties);
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      properties.push(`[key: string]: ${formatSchema(schema.additionalProperties)}`);
    }
    label = properties.length || schema.additionalProperties === false ? `{${properties.join("; ")}}` : "object (fields unspecified)";
  } else label = schema.type ?? "schema unspecified";
  return label + [
    schema.format,
    schema.minimum === undefined ? undefined : `>=${schema.minimum}`,
    schema.maximum === undefined ? undefined : `<=${schema.maximum}`,
    schema.minLength === undefined ? undefined : `min length ${schema.minLength}`,
    schema.maxLength === undefined ? undefined : `max length ${schema.maxLength}`,
    schema.minItems === undefined ? undefined : `min ${schema.minItems} items`,
    schema.maxItems === undefined ? undefined : `max ${schema.maxItems} items`,
    schema.pattern === undefined ? undefined : `pattern ${schema.pattern}`,
    schema.default === undefined ? undefined : `default ${JSON.stringify(schema.default)}`,
  ].filter((item) => item !== undefined).map((item) => ` (${item})`).join("");
}
