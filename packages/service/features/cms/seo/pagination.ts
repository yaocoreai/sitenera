import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { cmsConfigFrom, cmsSiteSeoConfigKey, parseSiteSeoDocument, readVersioned, siteTranslationGroup } from "../site/document.ts";
import { CmsValidationError } from "../shared.ts";

export const paginationSeoKey = "cms.seo.pagination";

export function paginationCopy(content: JsonValue | undefined) {
  if (!content || typeof content !== "object" || !("pagination" in content)) return;
  const copy = content.pagination;
  if (copy == null) return;
  if (typeof copy !== "object" || !("title" in copy) || !("description" in copy) || typeof copy.title !== "string" ||
      typeof copy.description !== "string" || ![copy.title, copy.description].every(text => /\{\{\s*pagination\.number\s*\}\}/.test(text))) {
    throw new CmsValidationError("Pagination title and description must include {{ pagination.number }}");
  }
  if ("urlFormat" in copy && copy.urlFormat !== "query" && copy.urlFormat !== "path") {
    throw new CmsValidationError("Invalid pagination URL format");
  }
  return { title: copy.title, description: copy.description };
}

export async function syncPaginationSource(database: Database, translation: Translation) {
  const record = await readVersioned(cmsConfigFrom(database), cmsSiteSeoConfigKey, parseSiteSeoDocument);
  if (!record) return;
  const copy = paginationCopy(record.value.content);
  const existing = await translation.readSource(paginationSeoKey);
  if (!copy) {
    if (existing?.key === paginationSeoKey) await translation.clear({ key: paginationSeoKey });
    return;
  }
  const source = existing?.source;
  if (source && typeof source === "object" && !Array.isArray(source) && "title" in source && "description" in source &&
        source.title === copy.title && source.description === copy.description) return;
  await translation.submit(siteTranslationGroup, paginationSeoKey, copy, undefined, { context: "SEO pagination title and description" });
}
