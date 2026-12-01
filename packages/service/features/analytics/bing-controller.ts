import { bingConfigKey, loadBingConnection, writeSettings } from "./search-config.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { defineValidator } from "../../common/route/validator.ts";
import { bingKeyPurpose, readBingReport, syncBingReport } from "./bing-performance.ts";

const schema = defineValidator(s => s.object({
  site: s.string().trim().min(1).max(512), apiKey: s.string().trim().max(512).optional(), revision: s.integer().min(0),
}));
export async function bingReport(ctx: RequestContext) {
  return ctx.json(await readBingReport(await ctx.app.database(), await ctx.app.config()));
}

export async function saveBing(ctx: RequestContext) {
  const input = ctx.parse(schema, ctx.body, "body");
  if (!URL.canParse(input.site)) ctx.fail(400, "invalid_site", "Enter the verified Bing site URL.");
  const site = new URL(input.site);
  if (!["https:", "http:"].includes(site.protocol) || site.username || site.password || site.search || site.hash)
    ctx.fail(400, "invalid_site", "Enter the verified Bing site URL.");
  const db = await ctx.app.database();
  const config = await ctx.app.config();
  const row = await loadBingConnection(config);
  const conflict = () => ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
  if ((row?.revision ?? 0) !== input.revision) return conflict();
  const encryptedKey = input.apiKey ? await (await ctx.app.crypto()).encrypt(input.apiKey, bingKeyPurpose) : row?.settings.encryptedKey;
  if (!encryptedKey) return ctx.fail(400, "missing_api_key", "Enter the Bing Webmaster API key.");
  const settings = { site: input.site, encryptedKey, scopeId: row?.settings.site === input.site ? row.settings.scopeId : crypto.randomUUID() };
  await writeSettings(ctx, bingConfigKey, settings, input.revision);
  return ctx.json(await readBingReport(db, config));
}

export async function syncBing(ctx: RequestContext) {
  const db = await ctx.app.database();
  const config = await ctx.app.config();
  try { await syncBingReport(db, config, await ctx.app.crypto(), ctx.signal); }
  catch { ctx.fail(502, "bing_sync_failed", (await loadBingConnection(config))?.error ?? "Bing Webmaster sync failed."); }
  return ctx.json(await readBingReport(db, config));
}
