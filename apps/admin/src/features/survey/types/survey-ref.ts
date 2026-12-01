export function isCmsSurveyRef(value: unknown): value is Readonly<{ reference: "survey"; id: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.reference !== "survey" || typeof record.id !== "string" || !record.id) return false;
  return Object.keys(record).every((key) => key === "id" || key === "reference");
}
