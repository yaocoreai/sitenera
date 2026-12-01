import { asRecord } from "./refs.ts";

export function resolveJsonLdId(id: string, base: string | null) {
  return id && URL.canParse(id, base ?? undefined) ? new URL(id, base ?? undefined).href : id;
}

export function isJsonLdReference(node: Readonly<Record<string, unknown>>) {
  return Object.keys(node).every((key) => key === "@id" || key === "@context");
}

export function jsonLdBase(context: unknown, inherited: string | null, documentUrl: string | null) {
  let base = inherited;
  for (const item of Array.isArray(context) ? context : [context]) {
    if (item === null) base = documentUrl;
    const override = asRecord(item)?.["@base"];
    if (override === null) base = null;
    else if (typeof override === "string" && URL.canParse(override, base ?? undefined)) base = new URL(override, base ?? undefined).href;
  }
  return base;
}
