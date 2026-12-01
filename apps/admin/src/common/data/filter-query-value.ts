import type { FormQueryValueCodec } from "@admin/common/form/types";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function uuidReferenceQueryValue(reference: string): FormQueryValueCodec {
  function read(value: unknown) {
    if (value === null) return null;
    if (!value || typeof value !== "object" || Array.isArray(value)
      || !("id" in value) || typeof value.id !== "string" || !uuid.test(value.id)
      || !("reference" in value) || value.reference !== reference) return undefined;
    return { id: value.id, reference };
  }

  return { encode: (value) => read(value) ?? undefined, decode: read };
}
