import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { readTranslationCopySource } from "../../common/translation/service.ts";
import { siteTranslationGroup } from "./site/document.ts";

export async function copyTranslationDocument(translation: Translation, fromKey: string, toKey: string) {
  const copy = await readTranslationCopySource(translation, fromKey);
  if (!copy) return;
  const { source, copies } = copy;
  await translation.submit(source.groupKey, toKey, source.source, copies, source.context ? { context: source.context } : undefined);
}

export async function submitSiteSource(
  _database: Database,
  translation: Translation | undefined,
  _siteId: string,
  key: string,
  source: JsonValue,
  context?: string,
) {
  if (!translation) return;
  await translation.submit(siteTranslationGroup, key, source, undefined, context ? { context } : undefined);
}
