import { log } from "@platform/log/index.ts";
import { markPageSnapshotWorkApplied } from "../page/snapshot-work.ts";
import { pageHtmlWarmAddress } from "../page/html-warm.ts";
import { refreshPagePublication, requestPageHtmlPublication, requestSiteHtmlPublication } from "../page/publication.ts";
import { automaticStaticOrigins, readStaticOriginRoutes } from "../page/static-origin-routes.ts";
import { optionalRenderTranslation } from "../field/render-translations.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { resolveTemplateExpressionValue, TemplateSyntaxError, TemplateValueError } from "@service/features/cms/contract/template.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { advancePublishedThemeGeneration, forgetCachePrefix, refreshPublicHostCache, refreshThemeDocumentCache, warmPageSnapshotTargets } from "../page/service.ts";
import { purgePublishedCmsDocuments } from "../page/edge-cache.ts";
import { createCmsThemeService, issueEditorTicket, issuePreviewTicket, ThemeKeyMissingError, verifyEditorTicket } from "./service.ts";
import { themeValidator } from "./validator.ts";

export async function validateBinding(ctx: RequestContext) {
  const { expression } = ctx.parse(themeValidator.validateBinding, ctx.body ?? {}, "body");
  try {
    resolveTemplateExpressionValue(expression, { setting: { value: "" } }, "http://localhost");
    return ctx.json({ error: null });
  } catch (error) {
    if (error instanceof TemplateSyntaxError) return ctx.json({ error: error.message });
    if (error instanceof TemplateValueError) return ctx.json({ error: null });
    throw error;
  }
}

export async function listThemes(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.list, ctx.query, "query");
  const themes = createCmsThemeService(await ctx.app.database());
  const listed = await run(ctx, () => themes.list(query.siteId));
  return ctx.json({ items: listed.items, total: listed.total });
}

export async function publishTheme(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.publish, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const config = await ctx.app.config();
  const theme = await run(ctx, () => createCmsThemeService(database, { config }).publish(body.themeId));
  const cache = await ctx.app.cache();
  await refreshPublicHostCache(database, cache, theme.siteId);
  await requestSiteHtmlPublication(ctx.app);
  await purgePublishedCmsDocuments(ctx, theme.siteId);
  return ctx.json(theme);
}

export async function manageStaticDocument(ctx: RequestContext) {
  const { url: address, operation, expectedRevision } = ctx.parse(themeValidator.staticDocument, ctx.body ?? {}, "body");
  const configuration = ctx.app.configuration;
  const { manageStaticDocument: manage, staticDocumentUrls } = configuration;
  const url = URL.parse(address);
  if (!manage || !url || url.href !== address) {
    return ctx.fail(404, "cms_static_document_unavailable", "Static document management is unavailable for this address");
  }
  if (!staticDocumentUrls?.includes(address) && (!automaticStaticOrigins(configuration).includes(url.origin) ||
      !(await readStaticOriginRoutes(await ctx.app.database(), configuration)).includes(address))) {
    return ctx.fail(404, "cms_static_document_unavailable", "Static document management is unavailable for this address");
  }
  if (operation === "status") return ctx.json(await run(ctx, () => manage(url, { operation })));
  if (expectedRevision === undefined) {
    return ctx.fail(400, "cms_static_document_revision_required", "The expected static document revision is required");
  }
  return ctx.json(await run(ctx, () => manage(url, { operation, expectedRevision })));
}

export async function copyTheme(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.copy, ctx.body ?? {}, "body");
  const themes = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => themes.copy(body.themeId)));
}

export async function readTheme(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.read, ctx.query, "query");
  const themes = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => themes.read(query.themeId)));
}

export async function updateTheme(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const themes = createCmsThemeService(database);
  const theme = await run(ctx, () => themes.update(body.themeId, {
    name: body.name,
    contentJson: body.contentJson,
    translationJson: body.translationJson,
    expectedRevision: body.expectedRevision,
  }));
  if (body.contentJson !== undefined) {
    const cache = await ctx.app.cache();
    await refreshThemeDocumentCache(database, cache, theme.siteId, theme.id);
    if (await advancePublishedThemeGeneration(database, cache, theme.id)) {
      await requestSiteHtmlPublication(ctx.app);
      await purgePublishedCmsDocuments(ctx, theme.siteId);
    }
  }
  return ctx.json(theme);
}

export async function listTemplates(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.templateList, ctx.query, "query");
  const templates = createCmsThemeService(await ctx.app.database());
  const listed = await run(ctx, () => templates.listTemplates(query.themeId, (query.page - 1) * query.pageSize, query.pageSize, query.content));
  return ctx.json({ items: listed.items, page: query.page, pageSize: query.pageSize, total: listed.total });
}

export async function readTemplate(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.templateRead, ctx.query, "query");
  const templates = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => templates.readTemplate(query.templateId)));
}

export async function createTemplate(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.templateCreate, ctx.body ?? {}, "body");
  const templates = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => templates.createTemplate(body)));
}

export async function updateTemplate(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.templateUpdate, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const templates = createCmsThemeService(database);
  const template = await run(ctx, () => templates.updateTemplate(body.templateId, {
    name: body.name,
    contentJson: body.contentJson,
    translationJson: body.translationJson,
    expectedRevision: body.expectedRevision,
  }));
  if (body.contentJson !== undefined) {
    const cache = await ctx.app.cache();
    await refreshThemeDocumentCache(database, cache, template.siteId, template.themeId, template.key);
    if (await advancePublishedThemeGeneration(database, cache, template.themeId)) {
      await requestSiteHtmlPublication(ctx.app);
      await purgePublishedCmsDocuments(ctx, template.siteId);
    }
  }
  return ctx.json(template);
}

export async function deleteTemplate(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.templateDelete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const templates = createCmsThemeService(database);
  const deleted = await run(ctx, () => templates.removeTemplate(body.templateId, body.expectedRevision));
  await refreshThemeDocumentCache(database, await ctx.app.cache(), deleted.siteId, deleted.themeId, deleted.key);
  return ctx.json(deleted);
}

export async function readPageDocument(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.pageRead, ctx.query, "query");
  const themes = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => themes.readPageDocument(query.pageId)));
}

export async function updatePageDocument(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.pageUpdate, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  const themes = createCmsThemeService(database);
  const rewritePage = () => refreshPagePublication(database, cache, { kind: "content", pageId: body.pageId, entryId: body.entryId });
  const { snapshotWorkMarker, ...page } = await run(ctx, () => themes.updatePageDocument(body),
    async () => { await rewritePage(); });
  if (snapshotWorkMarker) {
    const { targets, generation } = await rewritePage();
    await markPageSnapshotWorkApplied(cache, snapshotWorkMarker);
    await requestPageHtmlPublication(ctx.app, cache, targets, generation);
  }
  await purgePublishedCmsDocuments(ctx, page.siteId, undefined, { pageId: page.id });
  return ctx.json(page);
}

export async function listPageLocales(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.pageLocaleList, ctx.query, "query");
  const themes = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => themes.listPageLocales(query.pageId)));
}

export async function createPageLocale(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.pageLocaleCreate, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const translation = await optionalRenderTranslation(() => ctx.app.translation(), { document: true });
  const themes = createCmsThemeService(database, { translation });
  return ctx.json(await run(ctx, () => themes.createPageLocale(body.pageId, body.locale)));
}

export async function readPageLocale(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.pageLocaleRead, ctx.query, "query");
  const themes = createCmsThemeService(await ctx.app.database());
  return ctx.json(await run(ctx, () => themes.readPageLocale(query.pageId, query.locale)));
}

async function writePageLocale<T extends { siteId: string; locale: string; snapshotWorkMarker: string }>(
  ctx: RequestContext, pageId: string, locale: string,
  write: (themes: ReturnType<typeof createCmsThemeService>) => Promise<T>,
) {
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  const themes = createCmsThemeService(database);
  const rewrite = (language: string) => refreshPagePublication(database, cache, { kind: "locale-content", pageId, locale: language });
  const { snapshotWorkMarker, ...result } = await run(ctx, () => write(themes), async () => { await rewrite(locale); });
  const { targets, generation } = await rewrite(result.locale);
  await markPageSnapshotWorkApplied(cache, snapshotWorkMarker);
  const production = ctx.app.platform?.mode === "production";
  const { allowedOrigins = [], ops, publicStorageBase } = ctx.app.configuration;
  const localWorkers = ctx.app.platform?.deployment === "workers" && !ops;
  const inlineTargets = localWorkers ? targets.filter(target => !pageHtmlWarmAddress(target.url, allowedOrigins)) : targets;
  if (production && inlineTargets.length) {
    let translation: ReturnType<typeof ctx.app.translation> | undefined;
    try {
      await warmPageSnapshotTargets(database, cache, () => translation ??= ctx.app.translation(), inlineTargets, publicStorageBase);
    } catch (error) {
      log.warn({ module: "cms", feature: "page-snapshot-warm", message: "Page locale snapshot warm-up after save failed", error });
    }
  }
  await requestPageHtmlPublication(ctx.app, cache, targets, generation);
  await purgePublishedCmsDocuments(ctx, result.siteId, undefined, { pageId });
  return ctx.json(result);
}

export async function savePageLocale(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.pageLocaleSave, ctx.body ?? {}, "body");
  return writePageLocale(ctx, body.pageId, body.locale, themes => themes.savePageLocale(body));
}

export async function deletePageLocale(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.pageLocaleDelete, ctx.body ?? {}, "body");
  return writePageLocale(ctx, body.pageId, body.locale, themes => themes.deletePageLocale(body.pageId, body.locale, body.expectedRevision));
}

export async function deleteTheme(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.remove, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const themes = createCmsThemeService(database);
  const deleted = await run(ctx, () => themes.remove(body.themeId, body.expectedRevision));
  const cache = await ctx.app.cache();
  await refreshThemeDocumentCache(database, cache, deleted.siteId, deleted.id);
  await forgetCachePrefix(cache, `template:${deleted.id}:`);
  return ctx.json(deleted);
}

export async function issuePreviewTicketRoute(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.previewTicket, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  return ctx.json(await run(ctx, () => issuePreviewTicket(database, cache, {
    ...body,
    mode: ctx.app.platform.mode,
    serviceOrigin: ctx.app.configuration.allowedOrigins[0],
  })));
}

export async function issueEditorTicketRoute(ctx: RequestContext) {
  const body = ctx.parse(themeValidator.issue, ctx.body ?? {}, "body");
  try {
    return ctx.json(await issueEditorTicket(await ctx.app.cache(), ctx.app.secrets.themeKey, body));
  } catch (error) {
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_editor_invalid", error.message);
    if (error instanceof ThemeKeyMissingError) ctx.fail(503, "theme_key_missing", error.message);
    throw error;
  }
}

export async function verifyEditorTicketRoute(ctx: RequestContext) {
  const query = ctx.parse(themeValidator.verify, ctx.query, "query");
  return ctx.json(await verifyEditorTicket(await ctx.app.cache(), ctx.app.secrets.themeKey, query));
}

async function run<T>(ctx: RequestContext, action: () => Promise<T>, rewriteRejected?: () => Promise<void>) {
  try {
    return await action();
  } catch (error) {
    if (rewriteRejected && (error instanceof CmsNotFoundError || error instanceof CmsConflictError)) await rewriteRejected();
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_theme_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_theme_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_theme_invalid", error.message);
    throw error;
  }
}
