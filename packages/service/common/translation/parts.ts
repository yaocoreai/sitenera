import { AIInvalidJsonError } from "../ai/service.ts";
import { protectTranslationLiterals, TranslationShapeError } from "./shape.ts";
import type { JsonValue } from "@platform/schema/index.ts";

const partSize = 3000;
type Part = (value: JsonValue, previous: JsonValue | undefined, path: string, alreadyProtected?: boolean) => Promise<JsonValue>;

export type TranslationDocumentProjection = Readonly<{
  batches: readonly Readonly<Record<string, string>>[];
  restore(parts: readonly JsonValue[]): JsonValue;
}>;
type ProjectDocument = (value: JsonValue, context: string) => TranslationDocumentProjection | undefined;
let projectDocument: ProjectDocument | undefined;
export function registerTranslationDocumentProjector(project: ProjectDocument) {
  projectDocument = project;
}

async function translateTextBatch(batch: Readonly<Record<string, string>>, previous: Readonly<Record<string, string>> | undefined, path: string, translate: Part): Promise<Record<string, string>> {
  const entries = Object.entries(batch);
  const protectedTexts = entries.map(([key, value]) => ({ key, ...protectTranslationLiterals(value) }));
  const prompt = Object.fromEntries(protectedTexts.map(item => [item.key, item.text]));
  const prior = previous && Object.fromEntries(entries.filter(([key]) => previous[key] !== undefined).map(([key]) => [key, previous[key]!]));
  try {
    const output = await translate(prompt, prior, path, true);
    if (!output || typeof output !== "object" || Array.isArray(output)) throw new TranslationShapeError();
    const result: Record<string, string> = {};
    for (const item of protectedTexts) {
      const value = (output as Record<string, JsonValue>)[item.key];
      if (typeof value !== "string") throw new TranslationShapeError();
      result[item.key] = item.restore(value);
    }
    return result;
  } catch (error) {
    if (entries.length < 2 || !(error instanceof TranslationShapeError || error instanceof AIInvalidJsonError)) throw error;
    const middle = Math.ceil(entries.length / 2);
    const first = await translateTextBatch(Object.fromEntries(entries.slice(0, middle)), previous, path, translate);
    const rest = await translateTextBatch(Object.fromEntries(entries.slice(middle)), previous, path, translate);
    return { ...first, ...rest };
  }
}

export async function translateParts(value: JsonValue, previous: JsonValue | undefined, path: string, translate: Part): Promise<JsonValue> {
  if (value === null || typeof value === "boolean" || typeof value === "number" || value === "") return value;
  if (typeof value === "object" && !Object.keys(value).length) return value;
  const document = projectDocument?.(value, path);
  if (document) {
    const restored: JsonValue[] = [];
    const old = previous === undefined ? undefined : projectDocument?.(previous, path);
    for (const [index, batch] of document.batches.entries()) {
      restored.push(await translateTextBatch(batch, old?.batches[index], path + "[" + index + "]", translate));
    }
    return document.restore(restored);
  }
  if (typeof value !== "object" || JSON.stringify(value).length <= partSize) {
    return translate(value, previous, path);
  }
  if (Array.isArray(value)) {
    const result: JsonValue[] = [];
    let start = 0;
    while (start < value.length) {
      let end = start + 1;
      let size = JSON.stringify(value[start]).length;
      while (end < value.length) {
        size += JSON.stringify(value[end]).length + 1;
        if (size > partSize - 2) break;
        end++;
      }
      const old = Array.isArray(previous) ? previous : undefined;
      if (end === start + 1) {
        result.push(await translateParts(value[start]!, old?.[start], path + "[" + start + "]", translate));
      } else {
        const part = await translate(value.slice(start, end), old?.slice(start, end), path + "[" + start + ":" + end + "]");
        if (!Array.isArray(part)) throw new Error("Expected a translated array");
        result.push(...part);
      }
      start = end;
    }
    return result;
  }
  const entries: [string, JsonValue][] = [];
  const old = previous && typeof previous === "object" && !Array.isArray(previous) ? previous as Readonly<Record<string, JsonValue>> : {};
  for (const [key, child] of Object.entries(value)) {
    entries.push([key, await translateParts(child, old[key], path + "." + key, translate)]);
  }
  return Object.fromEntries(entries);
}
