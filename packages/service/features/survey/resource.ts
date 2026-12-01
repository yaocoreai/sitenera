import { placeResourceList, type CmsResourceDescriptor } from "@service/features/cms/extension.ts";

export function isCmsSurveyRef(value: unknown): value is Readonly<{ reference: "survey"; id: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.reference !== "survey" || typeof record.id !== "string" || !record.id) return false;
  return Object.keys(record).every((key) => key === "id" || key === "reference");
}

export const surveyResource: CmsResourceDescriptor = {
  name: "survey",
  matches: (reference) => reference === "survey",
  parse: (reference) => reference === "survey" ? { kind: "resource", resource: "survey", reference: "survey" } : undefined,
  toRef: ({ id }) => id ? { reference: "survey", id } : null,
  place(refs, _reference, record) {
    placeResourceList(refs, "survey", record);
  },
  valueReference(item, path) {
    if (!isCmsSurveyRef(item)) return null;
    return { path, resourceType: "survey", resourceId: item.id };
  },
  probes: { hit: ["survey"], miss: [] },
};
