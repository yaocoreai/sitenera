import { orm } from "@platform/database/builder.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { defineValidator } from "../../common/route/validator.ts";
import { cmsSiteOwnerId, readSiteRecord } from "../cms/service.ts";
import { loadSearchSettings } from "./search-config.ts";
import { googleToken, queryLandingPages, type GoogleAccount } from "./search-console.ts";
import { accountPurpose, shiftDay } from "./search-performance.ts";

const timeZone = "America/Los_Angeles";
const keywordLimit = 10;
const validator = defineValidator((s) => ({
  summary: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional() }),
  pages: s.object({
    siteId: s.single(s.string().trim().min(1).max(64)),
    keyword: s.single(s.string().trim().min(1).max(100)),
    endDay: s.single(s.string().pattern(/^\d{4}-\d{2}-\d{2}$/)),
    revision: s.single(s.coerce.integer().min(1)),
  }),
}));

type SearchConnection = NonNullable<Awaited<ReturnType<typeof loadSearchSettings>>>;
type Counts = { clicks: number; impressions: number };

function windows(endDay: string) {
  return {
    current: { from: shiftDay(endDay, -6), to: endDay },
    baseline: { from: shiftDay(endDay, -13), to: shiftDay(endDay, -7) },
  };
}

function scope(connection: SearchConnection | undefined) {
  return {
    siteId: cmsSiteOwnerId, timeZone, source: "google-search-console",
    property: connection?.settings.property ?? null, country: connection?.settings.country || null,
    device: connection?.settings.device || null, revision: connection?.revision ?? null,
  };
}

function metrics<T extends Counts>(value: T) {
  return { ...value, ctr: value.impressions > 0 ? value.clicks / value.impressions : null };
}

function delta(current: Counts, baseline: Counts) {
  const clicks = current.clicks - baseline.clicks;
  return { clicks, impressions: current.impressions - baseline.impressions,
    clickChangePercent: baseline.clicks > 0 ? (clicks / baseline.clicks) * 100 : null };
}

async function requireSite(ctx: RequestContext, siteId = cmsSiteOwnerId) {
  if (siteId !== cmsSiteOwnerId || !(await readSiteRecord(await ctx.app.config()))) {
    ctx.fail(404, "search_drop_site_not_found", "CMS site not found.");
  }
}

function scopeChanged(ctx: RequestContext): never {
  return ctx.fail(409, "search_drop_scope_changed", "Search settings or the comparison window changed. Read the summary again.");
}

async function keywordTotals(ctx: RequestContext, scopeId: string, periods: ReturnType<typeof windows>) {
  const { results } = await orm(await ctx.app.database()).table("analytics_search_days")
    .selectRaw("keyword, case when day >= ? then 1 else 0 end as current_window, sum(clicks) as clicks, sum(impressions) as impressions, count(distinct day) as observed_days", periods.current.from)
    .whereRaw("scope_id = ? and day >= ? and day <= ?", scopeId, periods.baseline.from, periods.current.to)
    .groupByRaw("keyword, current_window").getResult<{ keyword: string; current_window: number; clicks: number; impressions: number; observed_days: number }>();
  type KeywordMetrics = Counts & { observedDays: number; ctr: number | null };
  const current = new Map<string, KeywordMetrics>();
  const baseline = new Map<string, KeywordMetrics>();
  for (const row of results) {
    const window = Number(row.current_window) === 1 ? current : baseline;
    window.set(row.keyword, metrics({
      clicks: Number(row.clicks), impressions: Number(row.impressions), observedDays: Number(row.observed_days),
    }));
  }
  return { current, baseline };
}

export async function searchDropSummary(ctx: RequestContext) {
  const { siteId } = ctx.parse(validator.summary, ctx.query, "query");
  await requireSite(ctx, siteId);
  const config = await ctx.app.config();
  const connection = await loadSearchSettings(config);
  const sync = { syncedAt: connection?.syncedAt ?? null, throughDay: connection?.throughDay ?? null,
    failed: Boolean(connection?.error) };
  const report = { scope: scope(connection), sync };
  if (!connection?.settings.encryptedAccount || !connection.throughDay) return ctx.json({
    ...report, status: connection?.settings.encryptedAccount ? "not_synced" : "not_configured",
    windows: null, coverage: null, keywords: [],
  });

  const periods = windows(connection.throughDay);
  const { current, baseline } = await keywordTotals(ctx, connection.settings.scopeId, periods);
  const latest = await loadSearchSettings(config);
  if (latest?.revision !== connection.revision || latest.statusVersion !== connection.statusVersion) scopeChanged(ctx);
  const dropping = [];
  let comparableKeywords = 0;
  let keywordsWithMissingDays = 0;
  for (const [keyword, after] of current) {
    const before = baseline.get(keyword);
    if (!before) continue;
    if (after.observedDays < 7 || before.observedDays < 7) {
      keywordsWithMissingDays++;
      continue;
    }
    comparableKeywords++;
    if (after.clicks < before.clicks) dropping.push({ keyword, current: after, baseline: before, delta: delta(after, before) });
  }
  dropping.sort((left, right) => left.delta.clicks - right.delta.clicks || left.keyword.localeCompare(right.keyword, "en"));
  const pairedKeywords = comparableKeywords + keywordsWithMissingDays;
  return ctx.json({
    ...report, status: comparableKeywords ? "ready" : "no_comparison", windows: periods,
    coverage: { currentKeywords: current.size, baselineKeywords: baseline.size, comparableKeywords,
      currentOnly: current.size - pairedKeywords, baselineOnly: baseline.size - pairedKeywords,
      keywordsWithMissingDays, droppingKeywords: dropping.length, limit: keywordLimit },
    keywords: dropping.slice(0, keywordLimit),
  });
}

export async function searchDropPages(ctx: RequestContext) {
  const { siteId, keyword, endDay, revision } = ctx.parse(validator.pages, ctx.query, "query");
  await requireSite(ctx, siteId);
  const config = await ctx.app.config();
  const connection = await loadSearchSettings(config);
  if (!connection?.settings.encryptedAccount || connection.revision !== revision || connection.throughDay !== endDay) scopeChanged(ctx);
  const periods = windows(endDay);
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(10_000)]);
  let token: string;
  try {
    const secrets = await ctx.app.crypto();
    const account: GoogleAccount = JSON.parse(await secrets.decrypt(connection.settings.encryptedAccount, accountPurpose));
    token = await googleToken(account, signal);
  } catch {
    ctx.signal.throwIfAborted();
    return ctx.fail(502, "search_drop_provider_unavailable", "Could not connect to Google Search Console.");
  }
  const [current, baseline] = await Promise.allSettled([
    queryLandingPages(connection.settings, token, keyword, periods.current.from, periods.current.to, 1, signal),
    queryLandingPages(connection.settings, token, keyword, periods.baseline.from, periods.baseline.to, 1, signal),
  ]);
  ctx.signal.throwIfAborted();
  const latest = await loadSearchSettings(config);
  if (latest?.revision !== revision || latest.throughDay !== endDay) scopeChanged(ctx);
  if (current.status === "rejected" && baseline.status === "rejected") {
    ctx.fail(502, "search_drop_provider_unavailable", "Could not read either Google Search Console window.");
  }

  function index(result: typeof current) {
    return new Map(result.status === "fulfilled" ? result.value.items.map(({ url, ...performance }) => [url, metrics(performance)]) : []);
  }
  function coverage(result: typeof current) {
    return result.status === "fulfilled" ? { status: "available", count: result.value.items.length, truncated: result.value.hasMore }
      : { status: "unavailable", count: null, truncated: null };
  }
  const after = index(current);
  const before = index(baseline);
  const pages = [...new Set([...after.keys(), ...before.keys()])].map((url) => {
    const current = after.get(url) ?? null;
    const baseline = before.get(url) ?? null;
    return { url, current, baseline, delta: current && baseline ? delta(current, baseline) : null };
  }).sort((left, right) => (left.delta?.clicks ?? Infinity) - (right.delta?.clicks ?? Infinity) || left.url.localeCompare(right.url, "en"));
  return ctx.json({ scope: scope(connection), keyword, windows: periods,
    status: current.status === "fulfilled" && baseline.status === "fulfilled" ? "ready" : "partial",
    coverage: { current: coverage(current), baseline: coverage(baseline) }, pages });
}
