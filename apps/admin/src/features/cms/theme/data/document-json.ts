import { msg } from "@admin/common/i18n";
const documents = new Map<string, Record<string, unknown>>();
const documentCacheLimit = 12;
const jsonText = new WeakMap<object, string>();

const jsonPure = new WeakSet<object>();

export function readDocumentJson(contentJson: string): Record<string, unknown> {
  const cached = documents.get(contentJson);
  if (cached) {
    rememberDocument(contentJson, cached);
    return cached;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentJson);
  } catch {
    throw new Error(msg("Invalid content"));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(msg("Invalid content"));
  const record = parsed as Record<string, unknown>;
  rememberDocument(contentJson, record);
  return record;
}

const seenStack: object[] = [];

export function stringifyDocument(value: Record<string, unknown>): string {
  const written = writeJson(value);
  if (written.pure) rememberDocument(written.text, value);
  return written.text;
}

function rememberDocument(contentJson: string, record: Record<string, unknown>) {
  documents.delete(contentJson);
  documents.set(contentJson, record);
  while (documents.size > documentCacheLimit) {
    const oldest = documents.keys().next().value;
    if (oldest === undefined) break;
    documents.delete(oldest);
  }
}

function writeJson(value: unknown): { text: string; pure: boolean } {
  if (value === null || typeof value !== "object") return writePrimitive(value);
  const cached = jsonText.get(value);
  if (cached !== undefined) return { text: cached, pure: jsonPure.has(value) };
  for (let index = 0; index < seenStack.length; index += 1) {
    if (seenStack[index] === value) throw new TypeError("Converting circular structure to JSON");
  }
  seenStack.push(value);
  try {
    let text: string;
    let pure = true;
    if (Array.isArray(value)) {
      const parts = new Array<string>(value.length);
      for (let index = 0; index < value.length; index += 1) {
        const child = writeJsonChild(value[index]);
        if (!child.pure) pure = false;
        parts[index] = child.text;
      }
      text = `[${parts.join(",")}]`;
    } else {
      const parts: string[] = [];
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const child = (value as Record<string, unknown>)[key];
        if (child === undefined || typeof child === "function" || typeof child === "symbol") {
          pure = false;
          continue;
        }
        const written = writeJson(child);
        if (!written.pure) pure = false;
        parts.push(`${quotedKey(key)}:${written.text}`);
      }
      text = `{${parts.join(",")}}`;
    }
    jsonText.set(value, text);
    if (pure) jsonPure.add(value);
    return { text, pure };
  } finally {
    seenStack.pop();
  }
}

function writeJsonChild(value: unknown) {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return { text: "null", pure: false };
  return writeJson(value);
}

const jsonStringCacheLimit = 32;
const jsonStrings = new Map<string, string>();
const quotedKeyLimit = 128;
const quotedKeys = new Map<string, string>();

function quotedKey(key: string) {
  const cached = quotedKeys.get(key);
  if (cached !== undefined) return cached;
  const text = JSON.stringify(key);
  if (key.length <= 64 && quotedKeys.size < quotedKeyLimit) quotedKeys.set(key, text);
  return text;
}

function writePrimitive(value: unknown): { text: string; pure: boolean } {
  if (typeof value === "number" && !Number.isFinite(value)) return { text: "null", pure: false };
  if (typeof value === "string") return { text: jsonString(value), pure: true };
  const text = JSON.stringify(value);
  if (text === undefined) return { text: "null", pure: false };
  return { text, pure: true };
}

function jsonString(value: string) {
  if (value.length < 24) return JSON.stringify(value);
  const cached = jsonStrings.get(value);
  if (cached !== undefined) {
    jsonStrings.delete(value);
    jsonStrings.set(value, cached);
    return cached;
  }
  const text = JSON.stringify(value);
  jsonStrings.set(value, text);
  if (jsonStrings.size > jsonStringCacheLimit) {
    const oldest = jsonStrings.keys().next().value;
    if (oldest !== undefined) jsonStrings.delete(oldest);
  }
  return text;
}
