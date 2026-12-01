import { googleConfigKey, loadSearchSettings, writeSettings } from "./search-config.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { defineValidator } from "../../common/route/validator.ts";
import { googleToken, parseAccount, queryLandingPages, type GoogleAccount } from "./search-console.ts";
import { accountPurpose, readSearchReport, reportEnd, shiftDay, syncSearchReport } from "./search-performance.ts";

import { retainPlans } from "./serp/keyword-plans.ts";
import { firstScheduledDay, frequencies } from "./serp/cadence.ts";
import { channelList } from "./serp/config.ts";

const keywordsSchema = defineValidator(s => s.object({
  keywords: s.array(s.string().trim().min(1).max(100)).max(100), revision: s.integer().min(0),
}));

export async function readKeywords(ctx: RequestContext) {
  const config = await ctx.app.config();
  const row = await loadSearchSettings(config);
  const keywords = row?.settings.keywords ?? [];
  const plans = row?.settings.plans ?? [];
  const inherited = new Set(keywords.length > plans.length
    ? (await channelList(config)).channels.filter(c => c.enabled).map(c => c.legacyFrequency ?? "daily")
    : []);
  return ctx.json({ keywords, plans, inheritedFrequency: inherited.size > 1 ? null : [...inherited][0] ?? "daily", revision: row?.revision ?? 0 });
}

export async function saveKeywords(ctx: RequestContext) {
  const input = ctx.parse(keywordsSchema, ctx.body, "body");
  const row = await loadSearchSettings(await ctx.app.config());
  if ((row?.revision ?? 0) !== input.revision) ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
  const settings = row?.settings ?? {
    property: "", country: "", device: "", scopeId: crypto.randomUUID(), encryptedAccount: "",
  };
  const keywords = [...new Set(input.keywords)];
  await writeSettings(ctx, googleConfigKey, { ...settings, keywords, plans: retainPlans(row?.settings, keywords) }, input.revision);
  return readKeywords(ctx);
}

const inputSchema = defineValidator(s => s.object({
  property: s.string().trim().max(512), country: s.string().trim().max(3),
  device: s.enum(["", "MOBILE", "DESKTOP", "TABLET"] as const),
  keywords: s.array(s.string().trim().min(1).max(100)).max(100).optional(),
  account: s.string().max(8192).optional(), revision: s.integer().min(0),
}));

export async function searchReport(ctx: RequestContext) {
  return ctx.json(await readSearchReport(await ctx.app.database(), await ctx.app.config()));
}

export async function saveSearch(ctx: RequestContext) {
  const input = ctx.parse(inputSchema, ctx.body, "body");
  if (input.property && !/^sc-domain:[a-z0-9.-]+$/i.test(input.property) && !/^https?:\/\/[^\s?#]+$/i.test(input.property))
    ctx.fail(400, "invalid_property", "Use a Search Console domain or URL-prefix property.");
  if (input.country && !/^[a-z]{3}$/i.test(input.country)) ctx.fail(400, "invalid_country", "Enter a three-letter country code.");
  const db = await ctx.app.database();
  const config = await ctx.app.config();
  const row = await loadSearchSettings(config);
  const conflict = () => ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
  if ((row?.revision ?? 0) !== input.revision) return conflict();
  let encryptedAccount = row?.settings.encryptedAccount ?? "";
  if (input.account) {
    let account;
    try { account = parseAccount(input.account); }
    catch { return ctx.fail(400, "invalid_account", "Invalid Google service account JSON."); }
    encryptedAccount = await (await ctx.app.crypto()).encrypt(JSON.stringify(account), accountPurpose);
  }
  if (encryptedAccount && !input.property) ctx.fail(400, "invalid_property", "Enter the Search Console property.");
  const country = input.country.toLowerCase();
  const previous = row?.settings;
  const sameScope = previous && previous.property === input.property && previous.country === country && previous.device === input.device;
  const keywords = [...new Set(input.keywords ?? previous?.keywords ?? [])];
  const settings = { property: input.property, country, device: input.device,
    keywords, plans: retainPlans(previous, keywords), encryptedAccount,
    scopeId: sameScope ? previous.scopeId : crypto.randomUUID() };
  await writeSettings(ctx, googleConfigKey, settings, input.revision);
  return ctx.json(await readSearchReport(db, config));
}

export async function syncSearch(ctx: RequestContext) {
  const db = await ctx.app.database();
  const config = await ctx.app.config();
  try { await syncSearchReport(db, config, await ctx.app.crypto(), ctx.signal); }
  catch { ctx.fail(502, "search_sync_failed", (await loadSearchSettings(config))?.error ?? "Search Console sync failed."); }
  return ctx.json(await readSearchReport(db, config));
}

const landingPagesSchema = defineValidator(s => s.object({
  keyword: s.single(s.string().trim().min(1).max(100)),
  page: s.single(s.coerce.integer().min(1).max(100000000)).default(1),
}));

export async function landingPages(ctx: RequestContext) {
  const { keyword, page } = ctx.parse(landingPagesSchema, ctx.query, "query");
  const connection = await loadSearchSettings(await ctx.app.config());
  const to = connection?.throughDay ?? reportEnd();
  const from = shiftDay(to, -27);
  if (!connection?.settings.encryptedAccount) {
    return ctx.json({ configured: false, from, to, items: [], hasMore: false });
  }
  try {
    const secrets = await ctx.app.crypto();
    const account: GoogleAccount = JSON.parse(await secrets.decrypt(connection.settings.encryptedAccount, accountPurpose));
    const token = await googleToken(account, ctx.signal);
    const result = await queryLandingPages(connection.settings, token, keyword, from, to, page, ctx.signal);
    return ctx.json({ configured: true, from, to, ...result });
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith("Google ") ? error.message : "Could not load Google Search Console landing pages.";
    return ctx.fail(502, "search_landing_pages_failed", message);
  }
}

const keywordPlanSchema = defineValidator(s => s.object({
  keywords: s.array(s.string().trim().min(1).max(100)).min(1).max(100), revision: s.integer().min(0),
  frequency: s.enum(frequencies), enabled: s.boolean(), channelIds: s.array(s.string().min(1).max(64)),
}));

export async function saveKeywordPlans(ctx: RequestContext) {
  const input = ctx.parse(keywordPlanSchema, ctx.body, "body");
  const config = await ctx.app.config();
  const [row, { channels }] = await Promise.all([loadSearchSettings(config), channelList(config)]);
  if (!row || row.revision !== input.revision) return ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
  const targets = new Set(input.keywords);
  if (input.keywords.some(word => !row.settings.keywords.includes(word))) return ctx.fail(400, "missing_keyword", "Add this keyword to monitoring first.");
  const channelIds = [...new Set(input.channelIds)];
  if ((input.enabled && !channelIds.length) || channelIds.some(id => !channels.some(c => c.channelId === id && c.enabled)))
    return ctx.fail(400, "invalid_channel", "Select an available channel.");
  const plans = row.settings.plans ?? [];
  const now = new Date();
  const day = channels.filter(c => channelIds.includes(c.channelId)).map(c => firstScheduledDay(c.engine, now)).sort()[0] ?? now.toISOString().slice(0, 10);
  const changes = [...targets].map(keyword => {
    const previous = plans.find(p => p.keyword === keyword);
    const anchorDay = previous?.frequency === input.frequency && previous.enabled === input.enabled ? previous.anchorDay : day;
    return { keyword, channelIds, frequency: input.frequency, enabled: input.enabled, anchorDay };
  });
  await writeSettings(ctx, googleConfigKey, { ...row.settings, plans: [...plans.filter(p => !targets.has(p.keyword)), ...changes] }, input.revision);
  return readKeywords(ctx);
}
