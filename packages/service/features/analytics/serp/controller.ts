import { expr, Expression } from "@platform/database/expression.ts";
import { orm } from "@platform/database/builder.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { inspectQueueJob } from "../../../common/queue/service.ts";
import { loadSearchSettings } from "../search-config.ts";
import { keywordSchedule, nextKeywordCheck } from "./keyword-plans.ts";
import { serpConnection, channelList } from "./config.ts";
import { engines } from "./provider.ts";
import { enqueueSample } from "./work.ts";

const pageSchema = defineValidator(s => s.object({
  exactKeyword: s.single(s.string().trim().min(1).max(100)).optional(),
  channelId: s.single(s.string().min(1).max(64)).optional(),
  sortBy: s.single(s.enum(["keyword", "day", "engine", "provider", "country", "language", "market", "domain", "rank", "url"] as const)).default("day"),
  direction: s.single(s.enum(["asc", "desc"] as const)).default("desc"),
  pageSize: s.single(s.coerce.integer().min(1).max(100)).default(20), page: s.single(s.coerce.integer().min(1)).default(1), keyword: s.single(s.string().trim().max(100)).optional(), engine: s.single(s.enum(["", ...engines] as const)).optional() }));
const checkSchema = defineValidator(s => s.object({ engine: s.enum(engines), channelId: s.string().min(1).max(64), keyword: s.string().trim().min(1).max(100) }));

const completedSample = expr.eq(expr.col("status"), "complete");

export async function readSamples(ctx: RequestContext) {
  const { page, pageSize, keyword, exactKeyword, channelId, engine, sortBy, direction } = ctx.parse(pageSchema, ctx.query, "query");
  const db = await ctx.app.database();
  let list = orm(db).table("analytics_serp_samples");
  if (exactKeyword) list = list.where("keyword", exactKeyword);
  if (keyword) {
    const pattern = "%" + keyword.toLowerCase().replace(/[!%_]/g, "!$&") + "%";
    list = list.where(new Expression(({ name, bind }) => "lower(" + name("keyword") + ") like " + bind(pattern) + " escape '!'"));
  }
  const config = await ctx.app.config();
  const { channels } = await channelList(config);
  if (channelId) {
    const selected = channels.find(channel => channel.channelId === channelId);
    if (!selected) return ctx.fail(400, "unknown_channel", "Unknown channel.");
    list = list.where("engine", selected.engine).where("channel_id", selected.executionId);
  }
  if (engine) list = list.where("engine", engine);
  const today = new Date();
  const trendRange = exactKeyword ? {
    from: new Date(today.getTime() - 27 * 86_400_000).toISOString().slice(0, 10),
    to: today.toISOString().slice(0, 10),
    timeZone: "UTC" as const,
  } : null;
  const trend = trendRange ? (await list.select("day", "channel_id", "engine", "provider", "domain", "country", "language", "position", "status")
    .where("day", ">=", trendRange.from).where("day", "<=", trendRange.to)
    .where(completedSample)
    .orderBy("day").orderBy("revision").orderBy("id").getResult()).results : [];
  if (sortBy === "market") {
    list = list.orderBy("language", direction).orderBy("country", direction);
  } else {
    const column = sortBy === "rank" ? "position" : sortBy;
    if (column === "position" || column === "url") {
      list = list.orderByExpression(new Expression(({ name }) => "case when " + name(column) + " is null then 1 else 0 end"));
    }
    list = list.orderBy(column, direction);
  }
  const result = await list
    .select("id", "day", "engine", "keyword", "domain", "country", "language", "provider", "status", "position", "url", "result_count", "checked_at", "error", "job_id")
    .orderBy("keyword").orderBy("engine").orderBy("id")
    .paginate<{ status: string; job_id: string }>(page, pageSize);
  const items = await Promise.all(result.items.map(async row => {
    if (row.status !== "running" && row.status !== "queued") return row;
    const job = await inspectQueueJob(db, row.job_id);
    return job && ["unknown_outcome", "dead_letter", "expired", "cancelled"].includes(job.status)
      ? { ...row, status: "failed", error: "SERP check interrupted." } : row;
  }));
  const watchlist = await loadSearchSettings(config);
  const keywordPlan = watchlist?.settings.plans?.find(p => p.keyword === exactKeyword);
  const now = new Date();
  const timings = await Promise.all(channels.filter(c => c.enabled).map(async channel => {
    let history = orm(db).table("analytics_serp_samples").where(completedSample).select("checked_at")
      .where("channel_id", channel.executionId).where("engine", channel.engine);
    if (exactKeyword) history = history.where("keyword", exactKeyword);
    const last = await history.orderBy("checked_at", "desc").first<{ checked_at: string }>();
    return { channelId: channel.channelId, lastSuccessAt: last?.checked_at ?? null,
      canCheck: Boolean(keywordSchedule(keywordPlan, channel)) && Boolean(watchlist?.settings.keywords.includes(exactKeyword ?? "")),
      nextScheduledAt: nextKeywordCheck(watchlist?.settings, [channel], now, exactKeyword) };
  }));
  return ctx.json({ ...result, items, timings, trend, trendRange });
}

export async function readTrackingSummary(ctx: RequestContext) {
  const config = await ctx.app.config();
  const [watchlist, { channels }] = await Promise.all([loadSearchSettings(config), channelList(config)]);
  const keywords = watchlist?.settings.keywords ?? [];
  const now = new Date();
  const nextScheduledAt = nextKeywordCheck(watchlist?.settings, channels, now);
  const db = await ctx.app.database();
  const sampleFields = "keyword, engine, channel_id, provider, domain, country, language";
  const samples = orm(db).table("analytics_serp_samples")
    .selectRaw(`${sampleFields}, position, checked_at,
      count(*) over (partition by ${sampleFields}) as checks,
      row_number() over (partition by ${sampleFields} order by checked_at desc, day desc, revision desc, id desc) as sequence_number`)
    .whereRaw("status = 'complete'")
    .whereRaw(`keyword in (${keywords.map(() => "?").join(",")})`, ...keywords).compile();
  type Latest = { keyword: string; engine: string; channel_id: string; provider: string; domain: string;
    country: string; language: string; position: number | null; checked_at: string; checks: number };
  const latest = keywords.length ? await orm(db).table("ranked_samples").selectRaw("*")
    .withRaw(`ranked_samples as (${samples.sql})`, ...samples.bindings).whereRaw("sequence_number = 1").get<Latest>() : [];
  const statsByKeyword = new Map<string, { keyword: string; checks: number; lastSuccessAt: string }>();
  const scopeKey = (keyword: string, engine: string, id: string, provider: string, domain: string, country: string, language: string) =>
    JSON.stringify([keyword, engine, id, provider, domain, country, language]);
  const positions = new Map<string, number | null>();
  for (const row of latest) {
    const stat = statsByKeyword.get(row.keyword) ?? { keyword: row.keyword, checks: 0, lastSuccessAt: row.checked_at };
    stat.checks += Number(row.checks);
    if (row.checked_at > stat.lastSuccessAt) stat.lastSuccessAt = row.checked_at;
    statsByKeyword.set(row.keyword, stat);
    positions.set(scopeKey(row.keyword, row.engine, row.channel_id, row.provider, row.domain, row.country, row.language), row.position);
  }
  const monitoring = keywords.map(keyword => {
    const plan = watchlist?.settings.plans?.find(item => item.keyword === keyword);
    const selected = channels.filter(channel => channel.enabled && (!plan?.channelIds || plan.channelIds.includes(channel.channelId)));
    return { keyword, enabled: plan?.enabled ?? true, frequency: plan?.frequency ?? null,
      channels: selected.map(({ channelId, executionId, engine, provider, domain, country, language, legacyFrequency }) => ({
        channelId, engine, provider, domain, country, language, frequency: plan?.frequency ?? legacyFrequency ?? "daily",
        position: positions.get(scopeKey(keyword, engine, executionId, provider, domain, country, language)) ?? null,
      })) };
  });
  return ctx.json({ stats: [...statsByKeyword.values()], monitoring, nextScheduledAt });
}

export async function checkTerm(ctx: RequestContext) {
  const { engine, keyword, channelId } = ctx.parse(checkSchema, ctx.body, "body");
  const config = await ctx.app.config();
  const connection = await serpConnection(config, engine);
  const channel = connection.channels.find(c => c.channelId === channelId);
  if (!channel?.enabled) return ctx.fail(400, "serp_disabled", "Enable a SERP provider for this engine.");
  const settings = (await loadSearchSettings(config))?.settings;
  if (!settings?.keywords.includes(keyword))
    ctx.fail(400, "missing_keyword", "Add this keyword to monitoring first.");
  if (!keywordSchedule(settings?.plans?.find(plan => plan.keyword === keyword), channel!))
    return ctx.fail(400, "channel_not_selected", "Select this channel in the keyword settings.");
  const id = await enqueueSample(await ctx.app.database(), await ctx.app.queue(), engine, keyword, new Date().toISOString().slice(0, 10), channel);
  return ctx.json({ id });
}
