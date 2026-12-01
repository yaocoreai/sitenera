import type { AnySchema, SchemaNode } from "./types.ts";

export function isOptionalSchema(schema: AnySchema): boolean {
  if (schema.node.kind === "optional" || schema.node.kind === "default") {
    return true;
  }
  if (schema.node.kind === "nullable") {
    return isOptionalSchema(schema.node.inner);
  }
  return false;
}

export function hasDefaultSchema(schema: AnySchema): boolean {
  if (schema.node.kind === "default") return true;
  if (schema.node.kind === "optional" || schema.node.kind === "nullable") {
    return hasDefaultSchema(schema.node.inner);
  }
  return false;
}

export function unwrapsToKind(
  schema: AnySchema,
  kind: SchemaNode["kind"],
): boolean {
  if (schema.node.kind === kind) return true;
  if (
    schema.node.kind === "optional" ||
    schema.node.kind === "nullable" ||
    schema.node.kind === "default"
  ) {
    return unwrapsToKind(schema.node.inner, kind);
  }
  return false;
}
