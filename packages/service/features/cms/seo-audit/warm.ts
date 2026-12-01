import { log } from "@platform/log/index.ts";
import { htmlDocumentGenerationKey, htmlDocumentPathGenerationKey } from "@platform/http/cache-control.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { purgePublishedCmsDocuments } from "../page/edge-cache.ts";
import { requestPageHtmlPublication, requestSiteHtmlPublication } from "../page/publication.ts";
import { advancePagePathGenerations, pageTargetDocumentKeys, publicPageWarmTargets, warmPageSnapshotTargets } from "../page/service.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readDomainsRecord } from "../site/document.ts";
import { auditPageUrl, usesLocalPreview } from "./preview.ts";
import { publicOrigin } from "./work.ts";

const validator = defineValidator(s => ({
  clearSite: s.object({}),
  clearPage: s.object({ pageId: s.string().uuid() }),
  targets: s.object({
    pageId: s.single(s.string().uuid()).optional(),
    preparePayload: s.single(s.string().max(1)).optional(),
    locale: s.single(s.string().max(40)).optional(),
  }),
}));

async function warmDomains(ctx: RequestContext) {
  const db = await ctx.app.database();
  const { value } = await readDomainsRecord(cmsConfigFrom(db));
  const domains = value.items.filter(domain => domain.canonicalPolicy === "independent");
  return usesLocalPreview(ctx.app) ? domains.slice(0, 1) : domains;
}

export async function warmTargets(ctx: RequestContext) {
  const { pageId, locale, preparePayload } = ctx.parse(validator.targets, ctx.query, "query");
  const db = await ctx.app.database();
  const local = usesLocalPreview(ctx.app);
  const hosts = (await warmDomains(ctx)).filter(domain => local || publicOrigin(domain.host)).map(domain => domain.host);
  const targets = await publicPageWarmTargets(db, hosts, { pageId, locale });
  if (pageId && preparePayload === "1" && targets.length) {
    let translation: ReturnType<typeof ctx.app.translation> | undefined;
    try {
      await warmPageSnapshotTargets(db, await ctx.app.cache(), () => translation ??= ctx.app.translation(), targets, ctx.app.configuration.publicStorageBase);
    } catch (error) {
      log.warn({ module: "cms", feature: "page-snapshot-warm", message: "Payload warm-up failed before HTML warm-up", error });
    }
  }
  return ctx.json(targets.map(target => ({ ...target, url: auditPageUrl(target.url, local) })));
}

export async function clearWarmCache(ctx: RequestContext) {
  ctx.parse(validator.clearSite, ctx.body ?? {}, "body");
  await (await ctx.app.cache()).put(htmlDocumentGenerationKey, crypto.randomUUID());
  await requestSiteHtmlPublication(ctx.app);
  const cloudflareCleared = await purgePublishedCmsDocuments(ctx, cmsSiteOwnerId, undefined, { manual: true });
  return ctx.json({ cloudflareCleared });
}

export async function clearPageWarmCache(ctx: RequestContext) {
  const { pageId } = ctx.parse(validator.clearPage, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const targets = await publicPageWarmTargets(database, undefined, { pageId });
  const keys = pageTargetDocumentKeys(targets, htmlDocumentPathGenerationKey);
  if (!keys.length) ctx.fail(404, "cms_warm_page_unpublished", "No published page versions");
  const cache = await ctx.app.cache();
  await advancePagePathGenerations(cache, keys);
  await requestPageHtmlPublication(ctx.app, cache, targets);
  const cloudflareCleared = await purgePublishedCmsDocuments(ctx, cmsSiteOwnerId, undefined, { manual: true, pageId });
  return ctx.json({ cloudflareCleared });
}
