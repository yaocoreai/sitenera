import type { JsonValue } from "@platform/schema/index.ts";
import type { TranslationDocumentProjection } from "../../../common/translation/service.ts";

const mediaTypes = new Set(["image", "video", "audio", "file"]);
const richBlockTypes = new Set(["paragraph", "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem", "divider", "image", "video", "file", "audio", "table", "codeBlock", "toggleListItem"]);

export function hasTranslationText(value: JsonValue): boolean {
  if (typeof value === "string") return Boolean(value.trim());
  if (!value || typeof value !== "object") return false;
  const document = richTranslationDocument(value);
  const hasRichText = document && visitRichText(document.content);
  return hasRichText ?? Object.values(value).some(hasTranslationText);
}

type RichTranslationDocument = Record<string, JsonValue> & { content: JsonValue[] };

function richTranslationDocument(value: JsonValue): RichTranslationDocument | undefined {
  if (!value || Array.isArray(value) || typeof value !== "object") return;
  const document = value as Record<string, JsonValue>;
  if (Object.keys(document).length !== 1 || !Array.isArray(document.content) || !document.content.length) return;
  if (document.content.every(node => node && typeof node === "object" && "type" in node && richBlockTypes.has(String(node.type)))) return document as RichTranslationDocument;
}

type RichTextVisitor = (record: Record<string, JsonValue>, key: string, text: string) => void;

function visitRichText(node: JsonValue, visit?: RichTextVisitor, parent = "", mediaProps = false): boolean | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      if (typeof child === "string" && child.trim()) return;
      const found = visitRichText(child, visit, parent);
      if (found === undefined || (found && !visit)) return found;
    }
    return false;
  }
  if (!node || typeof node !== "object") return false;
  const record = node as Record<string, JsonValue>;
  if (record.type === "codeBlock") return false;
  if (record.type === "text" && record.styles && typeof record.styles === "object" && "code" in record.styles && record.styles.code === true) return false;
  for (const [key, item] of Object.entries(record)) {
    if (typeof item !== "string") {
      const found = visitRichText(item, visit, key, key === "props" && mediaTypes.has(String(record.type)));
      if (found === undefined || (found && !visit)) return found;
      continue;
    }
    if (mediaProps && (key === "url" || key === "provider")) continue;
    if (record.type === "link" && (key === "href" || key === "target")) continue;
    if (key === "id" && typeof record.type === "string" && richBlockTypes.has(record.type)) continue;
    if (!item.trim() || key === "type" || key === "referenceKey" || parent === "styles" || key === "textAlign") continue;
    const mediaText = mediaProps && (key === "assetAlt" || key === "name" || key === "label");
    if (!(key === "text" && record.type === "text") && key !== "caption" && key !== "alt" && !mediaText) return;
    if (!visit) return true;
    visit(record, key, item);
  }
  return false;
}

export function projectRichTranslation(value: JsonValue, context: string): TranslationDocumentProjection | undefined {
  if (context && !context.startsWith("cms.")) return;
  const document = richTranslationDocument(value);
  if (!document) return;

  const batches: Record<string, string>[] = [];
  const fields: { record: Record<string, JsonValue>; key: string; id: string; batch: number }[] = [];
  let size = 0;
  const result = structuredClone(document);
  const supported = visitRichText(result.content, (record, key, text) => {
    const id = "t" + fields.length;
    const length = JSON.stringify(text).length + id.length + 5;
    if (!batches.length || size + length > 2400) {
      batches.push({});
      size = 0;
    }
    size += length;
    const batch = batches.length - 1;
    batches[batch]![id] = text;
    fields.push({ record, key, id, batch });
  });
  if (supported === undefined) return;
  return {
    batches,
    restore(parts) {
      for (const { record, key, id, batch } of fields) {
        const part = parts[batch];
        if (!part || typeof part !== "object" || !(id in part)) throw new Error("Missing translated rich text");
        const text = (part as Record<string, JsonValue>)[id];
        if (typeof text !== "string") throw new Error("Invalid translated rich text");
        record[key] = text;
      }
      return result;
    },
  };
}
