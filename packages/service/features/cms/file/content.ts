import { type CmsSiteFileContentKind } from "@service/features/cms/contract/site-file.ts";
import { CmsValidationError, uuid } from "../shared.ts";
import { formatAssetReference } from "../value/index.ts";

export type { CmsSiteFileContentKind };

const fileReference = formatAssetReference("file");

export type CmsSiteFileAssetRef = Readonly<{
  reference: typeof fileReference;
  id: string;
}>;

export type CmsSiteFileContent = Readonly<
  { type: "text"; text: string } | CmsSiteFileAssetRef | { type: "url"; url: string }
>;

type CompleteSiteFileKinds<T extends readonly CmsSiteFileContentKind[]> = Exclude<CmsSiteFileContentKind, T[number]> extends never ? T : never;

const siteFileContentReaders = {
  text(record: Record<string, unknown>, keys: readonly string[]): CmsSiteFileContent | undefined {
    if (record.type !== "text" || !keys.every((key) => key === "type" || key === "text")) return undefined;
    if (typeof record.text !== "string" || record.text.length > 200_000) return undefined;
    return { type: "text", text: record.text };
  },
  asset(record: Record<string, unknown>, keys: readonly string[]): CmsSiteFileContent | undefined {
    if (record.reference !== fileReference || !keys.every((key) => key === "reference" || key === "id")) return undefined;
    return { reference: fileReference, id: uuid(record.id, "id") };
  },
  url(record: Record<string, unknown>, keys: readonly string[]): CmsSiteFileContent | undefined {
    if (record.type !== "url" || !keys.every((key) => key === "type" || key === "url")) return undefined;
    if (typeof record.url !== "string" || record.url.length > 2_048) return undefined;
    try {
      const url = new URL(record.url.trim());
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return { type: "url", url: url.toString() };
    } catch {
      return undefined;
    }
    return undefined;
  },
} satisfies Record<CmsSiteFileContentKind, (record: Record<string, unknown>, keys: readonly string[]) => CmsSiteFileContent | undefined>;

const siteFileContentReaderOrder = ["text", "asset", "url"] as const satisfies CompleteSiteFileKinds<["text", "asset", "url"]>;

export function siteFileContent(value: unknown): CmsSiteFileContent {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CmsValidationError("content must be a SiteFile content object");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (const kind of siteFileContentReaderOrder) {
    const parsed = siteFileContentReaders[kind](record, keys);
    if (parsed) return parsed;
  }
  throw new CmsValidationError("Invalid SiteFile content");
}

export function isSiteFileAssetContent(content: CmsSiteFileContent): content is CmsSiteFileAssetRef {
  return "reference" in content;
}

export function siteFileContentKind(content: CmsSiteFileContent): CmsSiteFileContentKind {
  return isSiteFileAssetContent(content) ? "asset" : content.type;
}

type SiteFilePublicAction =
  | { action: "redirect"; url: string }
  | { action: "asset"; id: string; contentType: string }
  | { action: "text"; text: string; contentType: string };

const siteFilePublicActions = {
  url(content: CmsSiteFileContent): SiteFilePublicAction | undefined {
    return "type" in content && content.type === "url" ? { action: "redirect", url: content.url } : undefined;
  },
  asset(content: CmsSiteFileContent, contentType: string | null, headerUnsafe: (value: string) => boolean): SiteFilePublicAction | undefined {
    if (!contentType || headerUnsafe(contentType) || !isSiteFileAssetContent(content)) return undefined;
    return { action: "asset", id: content.id, contentType };
  },
  text(content: CmsSiteFileContent, contentType: string | null, headerUnsafe: (value: string) => boolean): SiteFilePublicAction | undefined {
    if (!contentType || headerUnsafe(contentType) || !("type" in content) || content.type !== "text") return undefined;
    return { action: "text", text: content.text, contentType };
  },
} satisfies Record<CmsSiteFileContentKind, (content: CmsSiteFileContent, contentType: string | null, headerUnsafe: (value: string) => boolean) => SiteFilePublicAction | undefined>;

export function siteFilePublicAction(content: CmsSiteFileContent, contentType: string | null, headerUnsafe: (value: string) => boolean): SiteFilePublicAction | undefined {
  return siteFilePublicActions[siteFileContentKind(content)](content, contentType, headerUnsafe);
}

export function siteFileContentReferencesAsset(contentJson: string, assetId: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentJson);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  return record.reference === fileReference && record.id === assetId;
}
