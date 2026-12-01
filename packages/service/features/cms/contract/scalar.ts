export function isCmsNumberValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isCmsBooleanValue(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isCmsStringValue(value: unknown): value is string {
  return typeof value === "string";
}
