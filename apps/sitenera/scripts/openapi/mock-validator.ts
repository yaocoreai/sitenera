import { s } from "@platform/schema/index.ts";

export function defineValidator<T extends object>(build: (schema: typeof s) => T): Readonly<T> {
  if (typeof build !== "function") throw new TypeError("Validator builder must be a function");
  const built = build(s);
  if (!built || typeof built !== "object" || built instanceof Promise) {
    throw new TypeError("Validator builder must synchronously return a schema or schema record");
  }
  return Object.freeze(built);
}
