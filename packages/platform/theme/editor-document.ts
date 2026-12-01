export function cmsEditorDocument<Content>(content: Content) {
  return { content, references: [] as unknown[] };
}

export function emptyCmsRichTextEditorDocument() {
  return cmsEditorDocument([]);
}

export function emptyCmsMarkdownEditorDocument() {
  return { kind: "markdown" as const, content: "", references: [] as unknown[] };
}

export function isCmsEditorDocument(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.hasOwn(record, "content") && Array.isArray(record.references)
    && !Object.hasOwn(record, "version") && !Object.hasOwn(record, "value");
}
