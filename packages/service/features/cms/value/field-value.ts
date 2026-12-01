export function ownFieldValue<T>(fields: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
}
