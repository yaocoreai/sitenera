import { cmsPageCacheTag } from "@platform/http/cache-control.ts";
import { readTrimmedString } from "@platform/environment/read.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { log } from "@platform/log/index.ts";

const purgeZonePattern = /^[a-f0-9]{32}$/i;

export async function purgePublishedCmsDocuments(ctx: RequestContext, siteId: string, locale?: string, options?: { originPublished?: boolean; manual?: boolean; pageId?: string }) {
  const platform = ctx.app.platform;
  if (platform?.mode !== "production" || ctx.app.configuration.ops) return false;
  const { environment } = platform;
  const token = readTrimmedString(environment.CLOUDFLARE_CACHE_PURGE_TOKEN, "CLOUDFLARE_CACHE_PURGE_TOKEN");
  const configuredZones = readTrimmedString(environment.CLOUDFLARE_CACHE_ZONE_IDS, "CLOUDFLARE_CACHE_ZONE_IDS");
  if (!token && !configuredZones) return false;
  const zones = [...new Set((configuredZones ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean))];
  if (!token || !zones.length || zones.some(zone => !purgeZonePattern.test(zone))) {
    ctx.fail(502, "cms_edge_purge_configuration", options?.manual ? "Origin cache was cleared, but Cloudflare cache purge is not configured correctly."
      : "Content was saved, but Cloudflare cache purge is not configured correctly.");
  }
  if (options?.originPublished === false) {
    ctx.fail(502, "cms_edge_purge_origin_pending", "Content was saved, but the origin cache is still being refreshed.");
  }

  const tag = options?.pageId ? cmsPageCacheTag(siteId, options.pageId)
    : locale ? `cms:site:${siteId}:locale:${locale.toLowerCase()}` : `cms:site:${siteId}`;
  const results = await Promise.allSettled(zones.map(async zone => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ tags: [tag] }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Cloudflare cache purge returned HTTP ${response.status}`);
    }
    const result = await response.json() as { success?: boolean };
    if (result.success !== true) throw new Error("Cloudflare rejected the cache purge");
  }));
  const failures = results.flatMap((result, index) => result.status === "rejected" ? [{ zone: zones[index], error: result.reason }] : []);
  if (failures.length) {
    log.warn({ module: "cms", feature: "edge-cache", message: `Cloudflare cache purge failed for ${failures.length} zone(s)`,
      error: new AggregateError(failures.map(({ zone, error }) => new Error(zone + ": " + (error instanceof Error ? error.message : "Request failed")))) });
    ctx.fail(502, "cms_edge_purge_failed", options?.manual ? "Origin cache was cleared, but Cloudflare cache purge failed."
      : "Content was saved, but Cloudflare cache purge failed. Save again to retry.");
  }
  return true;
}
