import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { hasHeaderBreak } from "../public-path.ts";
import { CmsValidationError } from "../shared.ts";
import { siteFileContent } from "../file/content.ts";

const indexNowEndpoint = "https://api.indexnow.org/indexnow";
const indexNowBatchSize = 10_000;
const indexNowKeyPath = /^\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\.txt$/;
const servedFileSql = `select id from cms_files where path=? and (domain_id=? or domain_id is null)
  order by case when domain_id is null then 1 else 0 end, updated_at desc limit 1`;

type KeyFileRow = Readonly<{
  id: string;
  domain_id: string | null;
  path: string;
  content_json: string;
  content_type: string | null;
}>;

export type IndexNowKey = Readonly<{ key: string; path: string }>;

export type IndexNowPostResult =
  | Readonly<{ outcome: "submitted"; urlCount: number }>
  | Readonly<{ outcome: "failed"; reason: "rate_limit" | "rejected" | "unavailable"; urlCount: number }>;

export async function loadIndexNowKey(database: Database, domainId: string, fileId: string): Promise<IndexNowKey | undefined> {
  const db = orm(database);
  const row = await db
    .table("cms_files")
    .select("id", "domain_id", "path", "content_json", "content_type")
    .where("id", fileId)
    .first<KeyFileRow>();
  if (!row || (row.domain_id !== null && row.domain_id !== domainId)) return undefined;
  if (!row.content_type || hasHeaderBreak(row.content_type)) return undefined;
  let text: string;
  try {
    const content = siteFileContent(JSON.parse(row.content_json));
    if (!("type" in content) || content.type !== "text") return undefined;
    text = content.text.trim();
  } catch {
    return undefined;
  }
  const key = indexNowKeyPath.exec(row.path)?.[1];
  if (!key || key !== text || key.length < 8 || key.length > 128) return undefined;
  const served = await db
    .table("cms_files")
    .selectRaw("id")
    .whereRaw("path=? and (domain_id=? or domain_id is null)", row.path, domainId)
    .orderByRaw("case when domain_id is null then 1 else 0 end, updated_at desc")
    .limitRaw("1")
    .first<{ id: string }>();
  if (served?.id !== row.id) return undefined;
  return { key, path: row.path };
}

export async function requireIndexNowKey(database: Database, domainId: string, fileId: string) {
  if (await loadIndexNowKey(database, domainId, fileId)) return;
  throw new CmsValidationError("IndexNow key file must be a text file served on this domain at /{key}.txt");
}

export async function postIndexNow(input: Readonly<{
  host: string;
  key: string;
  path: string;
  urls: readonly string[];
  fetch?: typeof fetch;
}>): Promise<IndexNowPostResult> {
  const request = input.fetch ?? fetch;
  let accepted = 0;
  for (let offset = 0; offset < input.urls.length; offset += indexNowBatchSize) {
    const urlList = input.urls.slice(offset, offset + indexNowBatchSize);
    let response: Response;
    try {
      response = await request(indexNowEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host: input.host,
          key: input.key,
          keyLocation: `https://${input.host}${input.path}`,
          urlList,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { outcome: "failed", reason: "unavailable", urlCount: accepted };
    }
    if (response.status === 200 || response.status === 202) {
      accepted += urlList.length;
      continue;
    }
    return {
      outcome: "failed",
      reason: response.status === 429 ? "rate_limit" : "rejected",
      urlCount: accepted,
    };
  }
  return { outcome: "submitted", urlCount: accepted };
}
