import type { RequestContext } from "../../../common/route/controller.ts";
import { purgePublishedCmsDocuments } from "../page/edge-cache.ts";
import { publishCommittedEntryLists } from "./list-publication.ts";
import { refreshEntryRecord, refreshPageLocaleSet, refreshPageSeoBundle } from "../page/record-cache.ts";
import { resolvePublicRefs } from "../page/ref-type.ts";
import { groupFields, overlayLocalizedFields, readFields } from "../page/fields.ts";
import { collectKnownFieldRefs } from "../page/ref-scan.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readSiteRecord } from "../site/document.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { assertOpenCmsModule } from "../module/service.ts";
import { cmsTypeCatalog } from "../type-registry.ts";
import { createCmsEntryService } from "./service.ts";
import { entryValidator } from "./validator.ts";

function cmsTypes() {
  return cmsTypeCatalog();
}

const entryCodes = { notFound: "cms_entry_not_found", conflict: "cms_entry_conflict", invalid: "cms_entry_invalid" } as const;
const queryCodes = { notFound: "cms_entry_option_not_found", conflict: "cms_entry_option_conflict", invalid: "cms_entry_option_invalid" } as const;

export async function listEntries(ctx: RequestContext) {
  const query = ctx.parse(entryValidator.list, ctx.query, "query");
  const page = await run(ctx, entryCodes, (entries) => entries.list(query.moduleId, {
    offset: (query.page - 1) * query.pageSize,
    limit: query.pageSize,
    status: query.status,
    parentEntryId: query.parentEntryId,
  }));
  return ctx.json({ items: page.items, total: page.total, page: query.page, pageSize: query.pageSize });
}

export async function readEntry(ctx: RequestContext) {
  const query = ctx.parse(entryValidator.read, ctx.query, "query");
  const entry = await run(ctx, entryCodes, (entries) => entries.get(query.entryId));
  if (!entry) ctx.fail(404, "cms_entry_not_found", "CMS entry not found");
  return ctx.json(entry);
}

export async function createEntry(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.create, ctx.body ?? {}, "body");
  const created = await run(ctx, entryCodes, (entries) => entries.create(body.moduleId, { ...body }));
  const originPublished = await publishCommittedEntryLists(ctx.app, created.moduleId);
  if (created.page) await purgePublishedCmsDocuments(ctx, created.siteId, undefined, { originPublished });
  return ctx.json(created);
}

export async function reorderEntry(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.reorder, ctx.body ?? {}, "body");
  const moved = await run(ctx, entryCodes, (entries) => entries.reorder(body));
  if (moved.saved) await publishCommittedEntryLists(ctx.app, body.moduleId);
  return ctx.json({ saved: moved.saved, anchor: moved.anchor, located: moved.located });
}

export async function updateEntry(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  const updated = await run(ctx, entryCodes, (entries) => entries.update(body.entryId, { ...body }), () => refreshEntryRecord(database, cache, body.entryId));
  const originPublished = await publishCommittedEntryLists(ctx.app, updated.moduleId);
  if (updated.page) await purgePublishedCmsDocuments(ctx, updated.siteId, undefined, { originPublished });
  return ctx.json(updated);
}

export async function copyEntry(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.copy, ctx.body ?? {}, "body");
  const copied = await run(ctx, entryCodes, (entries) => entries.copy(body.entryId, { ...body }));
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  if (copied.page?.id) {
    await refreshPageLocaleSet(database, cache, copied.page.id);
    await refreshPageSeoBundle(database, cache, copied.page.id);
  }
  const originPublished = await publishCommittedEntryLists(ctx.app, copied.moduleId);
  if (copied.page) await purgePublishedCmsDocuments(ctx, copied.siteId, undefined, { originPublished });
  return ctx.json(copied);
}

export async function deleteEntry(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.delete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  const deleted = await run(ctx, entryCodes, (entries) => entries.delete(body.entryId, body.expectedRevision), () => refreshEntryRecord(database, cache, body.entryId));
  await publishCommittedEntryLists(ctx.app, deleted.moduleId);
  return ctx.json({ id: deleted.id, deleted: true });
}

export async function entrySchema(ctx: RequestContext) {
  const query = ctx.parse(entryValidator.schema, ctx.query, "query");
  return ctx.json(await run(ctx, queryCodes, (entries) => entries.schema(query.moduleId)));
}

export async function publicEntrySchema(ctx: RequestContext) {
  const query = ctx.parse(entryValidator.schema, ctx.query, "query");
  return ctx.json(await run(ctx, queryCodes, async (entries) => {
    await assertOpenCmsModule(await ctx.app.database(), query.moduleId);
    return entries.schema(query.moduleId, { openOnly: true });
  }));
}

export async function resolveEditorEntries(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.resolve, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, queryCodes, (entries) => entries.resolveEditor(body.siteId, { ...body })));
}

export async function entryQuery(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.query, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, queryCodes, (entries) => entries.query(body.moduleId, { ...body }, { includeHasMore: body.includeTotal === false })));
}

export async function publicEntryQuery(ctx: RequestContext) {
  const body = ctx.parse(entryValidator.query, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, queryCodes, async (entries) => {
    const database = await ctx.app.database();
    const { embeds, matches } = cmsTypes();
    const allowed = body.referenceScope === "assets"
      ? (reference: string) => reference.startsWith("asset.") && matches(reference)
      : matches;
    const result = await entries.query(body.moduleId, {
      ...body,
      discoverRefs: { embeds, matches: allowed },
    }, { publicAccess: true, deferTranslation: true });
    const { discoveredRefs, deferredTranslation, ...page } = result;
    const module = body.includeModuleFields && await readQueryModuleFields(ctx, database, body.moduleId, body.locale, allowed);
    const opened = await resolveEntryRefs(ctx, database, body.locale, [...(discoveredRefs ?? []), ...(module ? module.refs : [])]);
    const translated = deferredTranslation ? await deferredTranslation() : undefined;
    const fresh = (translated?.discoveredRefs ?? []).filter((ref) => !opened.visited.has(`${ref.reference}\0${ref.id}`));
    const followed = await continueEntryRefs(ctx, database, body.locale, opened, fresh);
    const translationComplete = (translated?.complete ?? page.translationComplete)
      && opened.complete
      && followed.complete
      && (!module || module.complete);
    return { ...page, ...(translated ? { items: translated.items } : {}), ...(module ? { moduleFields: module.fields } : {}), translationComplete, refs: followed.refs };
  }));
}

async function readQueryModuleFields(
  ctx: RequestContext,
  database: Awaited<ReturnType<RequestContext["app"]["database"]>>,
  moduleId: string,
  locale: string | undefined,
  matches: (reference: string) => boolean,
) {
  const cache = await ctx.app.cache();
  const [site, fields] = await Promise.all([
    readCmsSiteLocales(database, undefined, cache),
    readFields(database, [{ scope: "module", moduleId, ownerId: moduleId }], cache),
  ]);
  const complete = !site || !locale || locale === site.defaultLocale || fields.length === 0
    || await overlayLocalizedFields(database, await ctx.app.translation(), { ...site, siteId: cmsSiteOwnerId }, locale.toLowerCase(), fields);
  const { embeds } = cmsTypes();
  const refs = fields.flatMap((field) => collectKnownFieldRefs(field.value, field.fieldType, embeds, matches));
  return { fields: groupFields(fields), refs, complete };
}

async function resolveEntryRefs(
  ctx: RequestContext,
  database: Awaited<ReturnType<RequestContext["app"]["database"]>>,
  locale: string | undefined,
  initial: readonly { reference: string; id: string }[],
) {
  return walkEntryRefs(ctx, database, locale, initial);
}

async function continueEntryRefs(
  ctx: RequestContext,
  database: Awaited<ReturnType<RequestContext["app"]["database"]>>,
  locale: string | undefined,
  opened: Awaited<ReturnType<typeof resolveEntryRefs>>,
  initial: readonly { reference: string; id: string }[],
) {
  if (!initial.length) return opened;
  return walkEntryRefs(ctx, database, locale, initial, opened);
}

async function walkEntryRefs(
  ctx: RequestContext,
  database: Awaited<ReturnType<RequestContext["app"]["database"]>>,
  locale: string | undefined,
  initial: readonly { reference: string; id: string }[],
  opened?: Awaited<ReturnType<typeof resolvePublicRefs>>,
) {
  if (!initial.length && !opened) return { refs: {}, complete: true, visited: new Set<string>() };
  const cache = await ctx.app.cache();
  const site = await readSiteRecord(cmsConfigFrom(database, cache));
  if (!site) return opened ?? { refs: {}, complete: true, visited: new Set<string>() };
  return resolvePublicRefs({
    database,
    cache,
    translation: await ctx.app.translation(),
    host: {
      siteId: cmsSiteOwnerId,
      defaultLocale: site.value.defaultLocale.toLowerCase(),
      supportedLocales: site.value.supportedLocales.map((item) => item.toLowerCase()),
    },
    locale: (locale?.trim() || site.value.defaultLocale).toLowerCase(),
    catalog: cmsTypes(),
    ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
    ...(opened ? { visited: opened.visited, into: opened.refs } : {}),
    initial: [...initial],
  });
}

async function run<T>(
  ctx: RequestContext,
  codes: Readonly<{ notFound: string; conflict: string; invalid: string }>,
  action: (entries: ReturnType<typeof createCmsEntryService>) => Promise<T>,
  rewriteRejected?: () => Promise<void>,
) {
  try {
    return await action(createCmsEntryService(await ctx.app.database(), {
      cache: await ctx.app.cache(),
      translation: await ctx.app.translation(),
      ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
    }));
  } catch (error) {
    if (rewriteRejected && (error instanceof CmsNotFoundError || error instanceof CmsConflictError)) await rewriteRejected();
    if (error instanceof CmsNotFoundError) ctx.fail(404, codes.notFound, error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, codes.conflict, error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, codes.invalid, error.message);
    throw error;
  }
}
