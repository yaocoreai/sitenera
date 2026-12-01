import { s } from "@platform/schema/index.ts";

export type SchemaToolkit = typeof s;

export function defineValidator<T extends object>(
  build: (schema: SchemaToolkit) => T,
): Readonly<T> {
  if (typeof build !== "function") {
    throw new TypeError("Validator builder must be a function");
  }
  const built = build(s);
  if (!built || typeof built !== "object" || built instanceof Promise || "then" in (built as Record<string, unknown>)) {
    throw new TypeError("Validator builder must synchronously return a schema or schema record");
  }
  return Object.freeze(built);
}
