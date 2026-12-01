import { asRecord } from "./refs.ts";

export function readHiddens(document: unknown): readonly string[] {
  const value = asRecord(document)?.hiddens;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}
