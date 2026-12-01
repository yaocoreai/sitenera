export type CmsCodeDocument = Readonly<{
  language: string;
  content: string;
}>;

export function isCmsCodeDocument(value: unknown): value is CmsCodeDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => key === "language" || key === "content")
    && typeof record.language === "string"
    && typeof record.content === "string";
}
