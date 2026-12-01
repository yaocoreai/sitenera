const structuralKeys = new Set(["id", "key", "type", "target", "reference", "href"]);

export async function cmsTranslationSourceHash(value: string) {
  const normalized = value.normalize("NFC").replace(/\r\n?/g, "\n");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized)));
  return `sha256-v1:${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function cmsTranslationHashPath(segments: readonly string[]) {
  return segments.map((segment) => encodeURIComponent(segment).replaceAll(".", "%2E")).join(".");
}

export function readCmsTranslationParts(value: unknown) {
  if (isRecord(value) && Object.hasOwn(value, "cache")) {
    return {
      cache: value.cache,
      sourceHashes: stringMap(value.sourceHashes),
      override: isRecord(value.override) ? value.override : undefined,
    };
  }
  return { cache: value, sourceHashes: {} as Record<string, string>, override: undefined };
}

export function readPublishedCmsDocument(value: unknown): { document: unknown; sourceHashes: Record<string, string> } | undefined {
  if (!isRecord(value) || value.status !== "published" || !Object.hasOwn(value, "document")) return undefined;
  return { document: value.document, sourceHashes: stringMap(value.sourceHashes) };
}

export function cmsTranslationCacheValue(value: unknown) {
  const cache = readCmsTranslationParts(value).cache;
  if (!isRecord(cache) || !Object.hasOwn(cache, "sourceManifest")) return cache;
  const rest = { ...cache };
  delete rest.sourceManifest;
  return rest;
}

export async function collectCmsTranslationHashes(value: unknown, path: readonly string[] = [], output: Record<string, string> = {}) {
  const name = path.at(-1);
  if (name && structuralKeys.has(name)) return output;
  if (typeof value === "string") {
    output[cmsTranslationHashPath(path)] = await cmsTranslationSourceHash(value);
    return output;
  }
  if (isEditorDocument(value)) {
    const text = typeof value.content === "string" ? value.content : JSON.stringify(value.content);
    output[cmsTranslationHashPath([...path, "content"])] = await cmsTranslationSourceHash(text);
    return output;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => isRecord(item) && typeof item.id === "string")) {
      for (const item of value) {
        if (isRecord(item) && typeof item.id === "string") await collectCmsTranslationHashes(item, [...path, `$${item.id}`], output);
      }
      return output;
    }
    if (value.length > 0) output[cmsTranslationHashPath(path)] = await cmsTranslationSourceHash(JSON.stringify(value));
    return output;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key === "sourceManifest" || key === "sourceHashes" || key === "cache" || key === "override") continue;
      await collectCmsTranslationHashes(child, [...path, key], output);
    }
  }
  return output;
}

function isEditorDocument(value: unknown): value is { content: unknown; references: unknown[] } {
  if (!isRecord(value) || !Object.hasOwn(value, "content") || !Array.isArray(value.references)) return false;
  return !Object.hasOwn(value, "version") && !Object.hasOwn(value, "value");
}

function stringMap(value: unknown) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
