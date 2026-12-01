import type { AnySchema, SchemaNode } from "@platform/schema/index.ts";

type JsonSchema = Record<string, unknown>;

export function isSchema(value: unknown): value is AnySchema {
  return Boolean(value && typeof value === "object" && "node" in value && typeof (value as { safeParse?: unknown }).safeParse === "function");
}

export function schemaToJson(schema: AnySchema): JsonSchema {
  return convert(schema, new WeakSet(), 0);
}

export function provenExample(schema: AnySchema): unknown {
  const json = schemaToJson(schema);
  let example = exampleFor(json);
  if (example === undefined) return undefined;
  const shape = objectShape(schema);
  if (shape && example && typeof example === "object" && !Array.isArray(example)) {
    const value = { ...(example as Record<string, unknown>) };
    for (const [key, field] of Object.entries(shape)) {
      if (Object.hasOwn(value, key) && !accepts(field, value[key])) delete value[key];
    }
    example = value;
  }
  return accepts(schema, example) ? example : undefined;
}

export function exampleFor(schema: JsonSchema): unknown {
  if ("const" in schema) return schema.const;
  if ("default" in schema) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) return exampleFor(schema.anyOf[0] as JsonSchema);
  if (schema.type === "object") {
    const properties = schema.properties as Record<string, JsonSchema> | undefined;
    const value: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(properties ?? {})) {
      const example = exampleFor(property);
      if (example !== undefined) value[key] = example;
    }
    return value;
  }
  if (schema.type === "array") return arrayExample(schema);
  if (schema.type === "integer" || schema.type === "number") return numberExample(schema);
  if (schema.type === "boolean") return false;
  if (schema.type === "null") return null;
  if (schema.type === "string") return stringExample(schema);
  return undefined;
}

function arrayExample(schema: JsonSchema): unknown[] {
  if (Array.isArray(schema.prefixItems)) return schema.prefixItems.map((item) => exampleFor(item as JsonSchema));
  const item = schema.items as JsonSchema | undefined;
  if (!item || Array.isArray(item)) return [];
  const minimum = typeof schema.minItems === "number" ? schema.minItems : 0;
  const maximum = typeof schema.maxItems === "number" ? schema.maxItems : undefined;
  const count = maximum === undefined ? Math.max(minimum, 1) : Math.min(Math.max(minimum, 1), maximum);
  return Array.from({ length: Math.max(0, count) }, () => exampleFor(item));
}

function numberExample(schema: JsonSchema) {
  if (typeof schema.minimum === "number") return schema.minimum;
  if (typeof schema.exclusiveMinimum === "number") return schema.type === "integer" ? schema.exclusiveMinimum + 1 : schema.exclusiveMinimum;
  return 0;
}

function stringExample(schema: JsonSchema) {
  if (schema.format === "binary") return undefined;
  if (schema.format === "uuid") return "00000000-0000-4000-8000-000000000000";
  if (schema.format === "date") return "2026-01-01";
  if (schema.format === "date-time") return "2026-01-01T00:00:00.000Z";
  if (schema.format === "email") return "user@example.com";
  if (schema.format === "uri") return "https://example.com";
  const minimum = typeof schema.minLength === "number" ? schema.minLength : 1;
  const maximum = typeof schema.maxLength === "number" ? schema.maxLength : Math.max(minimum, 6);
  const length = Math.max(0, Math.min(Math.max(minimum, 1), maximum));
  const pattern = typeof schema.pattern === "string" ? schema.pattern : "";
  const digitOnly = pattern.includes("\\d") && !/[A-Za-z]/.test(pattern);
  const upper = /[A-Z]/.test(pattern) && !/[a-z]/.test(pattern);
  const unit = digitOnly ? "1" : upper ? "A" : "a";
  return unit.repeat(length);
}

function convert(schema: AnySchema, seen: WeakSet<object>, depth: number): JsonSchema {
  if (depth > 40 || seen.has(schema)) return {};
  const ancestry = [schema];
  seen.add(schema);
  try {
    let current = schema;
    let defaultValue: unknown;
    while (current.node.kind === "optional" || current.node.kind === "default" || current.node.kind === "single") {
      if (current.node.kind === "default") defaultValue = current.node.value;
      const inner = current.node.kind === "single" ? current.node.item : current.node.inner;
      if (seen.has(inner)) return {};
      ancestry.push(inner);
      seen.add(inner);
      current = inner;
    }
    if (current.node.kind === "nullable") {
      const schema = {
        anyOf: [convert(current.node.inner, seen, depth + 1), { type: "null" }],
        ...text(current.node),
      };
      return withDefault(schema, defaultValue);
    }
    if (current.node.kind === "lazy") {
      return withDefault(convert(current.node.get(), seen, depth + 1), defaultValue);
    }
    return withDefault({ ...core(current.node, seen, depth), ...text(current.node) }, defaultValue);
  } finally {
    for (const item of ancestry) seen.delete(item);
  }
}

function withDefault(schema: JsonSchema, defaultValue: unknown) {
  if (defaultValue !== undefined && isJson(defaultValue)) schema.default = defaultValue;
  return schema;
}

function core(node: SchemaNode, seen: WeakSet<object>, depth: number): JsonSchema {
  switch (node.kind) {
    case "string":
      return {
        type: "string",
        ...(node.minimumLength !== undefined ? { minLength: node.minimumLength } : {}),
        ...(node.maximumLength !== undefined ? { maxLength: node.maximumLength } : {}),
        ...(node.exactLength !== undefined ? { minLength: node.exactLength, maxLength: node.exactLength } : {}),
        ...(node.pattern ? { pattern: node.pattern } : {}),
        ...(node.format ? { format: node.format === "url" ? "uri" : node.format } : {}),
      };
    case "number":
    case "integer":
      return {
        type: node.kind,
        ...(node.minimum !== undefined ? { minimum: node.minimum } : {}),
        ...(node.maximum !== undefined ? { maximum: node.maximum } : {}),
        ...(node.exclusiveMinimum !== undefined ? { exclusiveMinimum: node.exclusiveMinimum } : {}),
        ...(node.exclusiveMaximum !== undefined ? { exclusiveMaximum: node.exclusiveMaximum } : {}),
        ...(node.multipleOf !== undefined ? { multipleOf: node.multipleOf } : {}),
      };
    case "boolean":
      return { type: "boolean" };
    case "null":
      return { type: "null" };
    case "literal":
      return isJson(node.value) ? { const: node.value } : {};
    case "enum":
      return { enum: node.values.filter(isJson) };
    case "array":
      return {
        type: "array",
        items: convert(node.item, seen, depth + 1),
        ...(node.minimumItems !== undefined ? { minItems: node.minimumItems } : {}),
        ...(node.maximumItems !== undefined ? { maxItems: node.maximumItems } : {}),
        ...(node.unique ? { uniqueItems: true } : {}),
      };
    case "tuple":
      return { type: "array", prefixItems: node.items.map((item) => convert(item, seen, depth + 1)), minItems: node.items.length, maxItems: node.items.length };
    case "object": {
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, property] of Object.entries(node.shape)) {
        properties[key] = convert(property, seen, depth + 1);
        if (!isOptional(property.node)) required.push(key);
      }
      return {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
        ...additionalProperties(node, seen, depth),
      };
    }
    case "record":
      return { type: "object", additionalProperties: convert(node.value, seen, depth + 1) };
    case "union":
      return { anyOf: node.options.map((option) => convert(option, seen, depth + 1)) };
    case "discriminated-union":
      return {
        anyOf: Object.values(node.options).map((option) => convert(option, seen, depth + 1)),
        discriminator: { propertyName: node.discriminator },
      };
    case "lazy":
      return convert(node.get(), seen, depth + 1);
    case "files":
      return { type: "string", format: "binary" };
    default:
      return {};
  }
}

function additionalProperties(node: Extract<SchemaNode, { kind: "object" }>, seen: WeakSet<object>, depth: number): JsonSchema {
  if (node.unknownKeys === "strict") return { additionalProperties: false };
  if (node.unknownKeys === "passthrough") return { additionalProperties: true };
  if (node.unknownKeys === "catchall" && node.catchall) return { additionalProperties: convert(node.catchall, seen, depth + 1) };
  return {};
}

export function objectShape(schema: AnySchema) {
  const seen = new Set<AnySchema>();
  let current = schema;
  while (!seen.has(current)) {
    seen.add(current);
    const node = current.node;
    if (node.kind === "object") return node.shape;
    if (node.kind === "optional" || node.kind === "default" || node.kind === "nullable") current = node.inner;
    else if (node.kind === "single") current = node.item;
    else return undefined;
  }
  return undefined;
}

function accepts(schema: AnySchema, value: unknown) {
  try {
    return documentedSchema(schema).safeParse(value).success;
  } catch {
    return false;
  }
}

function documentedSchema(schema: AnySchema) {
  const seen = new Set<AnySchema>();
  let current = schema;
  while (!seen.has(current)) {
    seen.add(current);
    const node = current.node;
    if (node.kind === "optional" || node.kind === "default" || node.kind === "nullable") current = node.inner;
    else if (node.kind === "single") current = node.item;
    else return current;
  }
  return schema;
}

function isOptional(node: SchemaNode): boolean {
  return node.kind === "optional" || node.kind === "default" || (node.kind === "single" && isOptional(node.item.node)) || (node.kind === "nullable" && isOptional(node.inner.node));
}

function text(node: SchemaNode) {
  return node.description ? { description: node.description } : {};
}

function isJson(value: unknown): value is string | number | boolean | null {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}
