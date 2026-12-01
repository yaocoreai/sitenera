import type { JsonValue } from "@platform/schema/index.ts";

function record(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function inheritSettings(source: JsonValue | undefined, local: JsonValue): JsonValue {
  if (local === null || (typeof local === "string" && !local.trim())) return source ?? local;
  if (Array.isArray(local) && Array.isArray(source)) {
    const byId = new Map(source.flatMap(item => record(item) && typeof item.id === "string" ? [[item.id, item] as const] : []));
    return local.map(item => record(item) && typeof item.id === "string" ? inheritSettings(byId.get(item.id), item) : item);
  }
  if (!record(source) || !record(local) || "reference" in local || "reference" in source) return local;
  const result = { ...source };
  for (const [key, value] of Object.entries(local)) {
    if (key === "content" && Array.isArray(value) && !value.length && Array.isArray(source[key])) continue;
    result[key] = inheritSettings(source[key], value);
  }
  return result;
}

export function localizedPageContent(source: JsonValue | null, local: JsonValue): JsonValue {
  if (!record(source) || !record(source.slots) || !record(local) || !record(local.slots)) return local;
  const slots = { ...local.slots };
  for (const [slot, items] of Object.entries(slots)) {
    const originals = source.slots[slot];
    if (!Array.isArray(items) || !Array.isArray(originals)) continue;
    const sections = new Map(originals.flatMap(item =>
      record(item) && typeof item.id === "string" ? [[item.id, item] as const] : [],
    ));
    slots[slot] = items.map(item => {
      if (!record(item) || typeof item.id !== "string") return item;
      const original = sections.get(item.id);
      if (!original || original.key !== item.key) return item;
      const result = { ...item };
      for (const key of ["settings", "messages"]) {
        if (record(original[key])) result[key] = inheritSettings(original[key], item[key] ?? {});
      }
      return result;
    });
  }
  return { ...local, slots };
}
