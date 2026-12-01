export function normalizeAccount(value: string) {
  return value.trim();
}

export function normalizeEmail(value: string | null | undefined) {
  if (value == null) return null;
  const text = value.trim().toLowerCase();
  return text || null;
}

export function clipText(value: string | null | undefined, maxLength: number) {
  if (value == null) return null;
  const text = value.trim();
  if (!text) return null;
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}
