const cmsDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const cmsTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const cmsDateTimePattern = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(Z)?$/;

export function isCmsDateValue(value: unknown): value is string {
  return typeof value === "string" && cmsDatePattern.test(value.trim());
}

export function isCmsTimeValue(value: unknown): value is string {
  return typeof value === "string" && cmsTimePattern.test(value.trim());
}

export function isCmsDateTimeValue(value: unknown): value is string {
  return typeof value === "string" && cmsDateTimePattern.test(value.trim());
}

export function normalizeCmsTimeValue(value: unknown) {
  if (typeof value !== "string") return value;
  return value.length === 5 ? `${value}:00` : value;
}

export function normalizeCmsDateTimeValue(value: unknown) {
  if (typeof value !== "string") return value;
  const spaced = cmsDateTimePattern.exec(value);
  if (!spaced) return value;
  const clock = spaced[2]!.length === 5 ? `${spaced[2]}:00` : spaced[2];
  return `${spaced[1]}T${clock}Z`;
}
