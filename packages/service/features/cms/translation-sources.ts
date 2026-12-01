import { assetProviderEditsLinkCopy } from "./contract/asset-driver.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { siteTranslationGroup } from "./site/document.ts";
import { hasTranslationText } from "./field/rich-translation.ts";
import { themeContentTranslation } from "./theme/details.ts";
import type { ThemeContentScope, ThemeTranslationCatalog } from "./theme/content-translation.ts";

import {
  prepareTranslationSourceIntent,
  prepareTranslationSourceRetirement,
  prepareTranslationSourceRetirements,
  readTranslationSourceIntents,
  reconcileTranslationSourceIntents,
  type TranslationSourceOwner,
} from "../../common/translation/service.ts";

const ownerTables = {
  layout: "cms_themes",
  template: "cms_theme_templates",
  page: "cms_pages",
  asset: "cms_asset_resource_extensions",
} as const;

type Owner = keyof typeof ownerTables;

export function prepareCmsTranslationSource(
  database: Database,
  input: { key: string; owner: Owner; id: string; revision: number; source?: JsonValue; copyKey?: string },
  options: { historicalContent?: string; initiallyEmpty?: boolean; historicalAsset?: boolean; unchangedSourceChecksum?: string } = {},
) {
  const { owner, id, source, ...intent } = input;
  const historical = options.historicalContent !== undefined || options.historicalAsset;
  const condition = options.historicalContent !== undefined
    ? { sql: `exists (select 1 from ${ownerTables[owner]} where id=? and content_json collate binary=?)`, values: [id, options.historicalContent] }
    : options.historicalAsset
      ? { sql: "exists (select 1 from cms_asset_resource_extensions where id=? and revision=?)", values: [id, intent.revision] }
      : { sql: `changes()>0 and exists (select 1 from ${ownerTables[owner]} where id=?)`, values: [id] };
  return prepareTranslationSourceIntent(database, {
    ...intent,
    groupKey: siteTranslationGroup,
    owner: { type: owner, id },
    source: source !== undefined && !hasTranslationText(source) ? {} : source,
  }, {
    condition,
    onlyIfMissing: Boolean(historical),
    initiallyEmpty: options.initiallyEmpty || options.historicalContent !== undefined,
    unchangedSourceChecksum: options.unchangedSourceChecksum,
  });
}

export function prepareCmsTranslationRetirement(database: Database, key: string, revision: number, pageId?: string) {
  return prepareTranslationSourceRetirement(database, siteTranslationGroup, key, revision, pageId
    ? { sql: "not exists (select 1 from cms_pages where id=?)", values: [pageId] }
    : undefined);
}

export function prepareThemeTemplateTranslationRetirement(database: Database, prefix: string, themeId: string) {
  return prepareTranslationSourceRetirements(database, siteTranslationGroup, {
    sql: "select ? || id as intent_key, revision as intent_revision from cms_theme_templates where theme_id=?",
    values: [prefix, themeId],
  });
}

export const readCmsTranslationStates = readTranslationSourceIntents;

export function reconcileCmsTranslationSources(
  database: Database,
  translation: Translation,
  loadCatalog: () => Promise<ThemeTranslationCatalog>,
  limit = 20,
) {
  let catalog: Promise<ThemeTranslationCatalog> | undefined;
  return reconcileTranslationSourceIntents(database, translation, {
    groupKey: siteTranslationGroup, context: "CMS content", hasText: hasTranslationText, limit,
    resolve: owner => projectCurrentDocument(database, owner, () => catalog ??= loadCatalog()),
    ownerCondition: owner => {
      if (!Object.hasOwn(ownerTables, owner.type)) throw new Error("Invalid CMS translation owner");
      return { sql: `exists (select 1 from ${ownerTables[owner.type as Owner]} where id=?)`, values: [owner.id] };
    },
  });
}

async function projectCurrentDocument(database: Database, owner: TranslationSourceOwner, loadCatalog: () => Promise<ThemeTranslationCatalog>) {
  const db = orm(database);
  let document: { content_json: string } | null;
  let scope: ThemeContentScope;
  if (owner.type === "layout") {
    document = await db.table("cms_themes").where("id", owner.id).select("content_json").first<{ content_json: string }>();
    scope = { kind: "layout" };
  } else if (owner.type === "template") {
    const template = await db.table("cms_theme_templates").where("id", owner.id)
      .select("content_json", "key").first<{ content_json: string; key: string }>();
    if (!template) return;
    document = template;
    scope = { kind: "template", templateKey: template.key };
  } else if (owner.type === "page") {
    document = await db.table("cms_pages").where("id", owner.id).select("content_json").first<{ content_json: string }>();
    scope = { kind: "page" };
  } else {
    return;
  }
  if (!document) return;
  const content = JSON.parse(document.content_json) as JsonValue;
  if (scope.kind === "page" && !hasTranslationText(content)) return {};
  return themeContentTranslation(document.content_json, await loadCatalog(), scope);
}

export async function registerHistoricalAssetTranslationSources(database: Database) {
  type Asset = { id: string; revision: number; provider_key: string; title: string | null; alt: string | null };
  const db = orm(database);
  let after = "";
  for (;;) {
    const rows = await db.table("cms_asset_resource_extensions").as("asset")
      .selectRaw("asset.id,asset.revision,asset.title,asset.alt,provider.provider_key")
      .joinRaw("join cms_asset_sources provider on provider.id=asset.source_id")
      .whereRaw("asset.id>?", after).orderByRaw("asset.id").limitRaw(50).getResult<Asset>();
    if (!rows.results.length) return;
    const candidates = rows.results.map(row => {
      const link = assetProviderEditsLinkCopy(row.provider_key);
      const key = (link ? "cms.link." : "cms.storage.") + row.id;
      const copy = link ? row.title : row.alt;
      return { key, id: row.id, revision: Number(row.revision), source: copy?.trim() ? { [link ? "title" : "alt"]: copy } : {} };
    });
    const managed = await readCmsTranslationStates(database, candidates.map(row => row.key));
    const writes = candidates.filter(row => !managed.has(row.key)).map(row =>
      prepareCmsTranslationSource(database, { ...row, owner: "asset" }, { historicalAsset: true }));
    if (writes.length) await database.batch(writes);
    after = rows.results.at(-1)!.id;
  }
}
