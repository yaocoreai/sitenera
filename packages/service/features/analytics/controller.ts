import { readCountryHistory } from "./history-countries.ts";
import { errorText, log } from "@platform/log/index.ts";
import { scopesAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { AnalyticsCollectError, collectAnalyticsHit } from "./collect.ts";
import { readAnalyticsOverview } from "./report.ts";
import { readAnalyticsSettings } from "./settings.ts";
import { analyticsMaxRangeDays, localDaySpan } from "./time.ts";
import { analyticsValidator } from "./validator.ts";

export async function collectAnalytics(ctx: RequestContext) {
  const bot = (await ctx.app.bot()).resolve(ctx).isBot;
  if (bot || ctx.headers.get("x-sitenera-preview") === "1") return ctx.empty(204);
  const payload = readCollectPayload(ctx);
  if (payload.preview === true) return ctx.empty(204);
  const body = ctx.parse(analyticsValidator.collect, payload, "body");
  const host = normalizeHost(ctx.headers.get("host"));
  if (!host) return ctx.empty(204);
  const geo = await (await ctx.app.geo()).resolve(ctx);
  try {
    const result = await collectAnalyticsHit(
      await ctx.app.database(),
      await ctx.app.telemetry(),
      await ctx.app.cache(),
      await ctx.app.crypto(),
      {
        host,
        mode: ctx.app.platform.mode,
        userAgent: ctx.headers.get("user-agent"),
        country: geo.countryCode || "unknown",
        euCountry: geo.isEuCountry === true,
        region: geo.regionCode || "",
        preview: false,
        bot: false,
        scopeVisitorCookie: ctx.app.platform.deployment === "workers" && scopesAnalyticsVisitorCookie(ctx.app.platform.environment, host),
        cookies: ctx.cookie,
        body: {
          nonce: body.nonce,
          sessionId: body.sessionId,
          pageviewId: body.pageviewId,
          path: body.path,
          entryId: body.entryId ?? "",
          pageSequence: body.pageSequence,
          engagementMs: body.engagementMs,
          engaged: body.engaged,
          source: body.source ?? "",
          medium: body.medium ?? "",
          campaign: body.campaign ?? "",
          referrerHost: body.referrerHost ?? "",
          clickId: body.clickId === true,
          locale: body.locale ?? "",
          sessionStartDay: body.sessionStartDay ?? "",
          sessionStartedAt: body.sessionStartedAt ?? 0,
          channel: body.channel ?? "",
          leave: body.leave === true,
          kind: body.kind ?? "",
          action: body.action ?? "",
          screen: body.screen ?? 0,
          metric: body.metric ?? 0,
        },
      },
    );
    if (result.status === "ignored") return ctx.empty(204);
    return ctx.json({
      sessionStartDay: result.sessionStartDay,
      sessionStartedAt: result.sessionStartedAt,
      source: result.source,
      medium: result.medium,
      campaign: result.campaign,
      channel: result.channel,
    });
  } catch (error) {
    if (error instanceof AnalyticsCollectError) ctx.fail(400, "analytics_invalid", error.message);
    log.error({
      module: "analytics",
      feature: "collect",
      message: `requestId=${ctx.requestId}`,
      error: errorText(error),
    });
    ctx.fail(503, "analytics_unavailable", "Analytics collection is unavailable");
  }
}

export async function readAnalyticsSettingsRoute(ctx: RequestContext) {
  const query = ctx.parse(analyticsValidator.settingsRead, ctx.query, "query");
  return ctx.json(await readAnalyticsSettings(await ctx.app.database(), query.siteId));
}

export async function readAnalyticsOverviewRoute(ctx: RequestContext) {
  const query = ctx.parse(analyticsValidator.overview, ctx.query, "query");
  if (query.from > query.to) ctx.fail(400, "analytics_invalid", "Invalid date range");
  if (localDaySpan(query.from, query.to) > analyticsMaxRangeDays) ctx.fail(400, "analytics_invalid", "Date range is too long");
  const history = await readCountryHistory(ctx.app.platform.environment.TELEMETRY_HISTORY);
  return ctx.json(await readAnalyticsOverview(await ctx.app.database(), await ctx.app.telemetry(), query, history));
}

function readCollectPayload(ctx: RequestContext): Record<string, unknown> {
  const type = ctx.contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!type.startsWith("text/")) return (ctx.body ?? {}) as Record<string, unknown>;
  if (typeof ctx.body !== "string") ctx.fail(400, "analytics_invalid", "Invalid JSON input");
  let parsed: unknown;
  try {
    parsed = JSON.parse(ctx.body);
  } catch {
    ctx.fail(400, "analytics_invalid", "Invalid JSON input");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    ctx.fail(400, "analytics_invalid", "Invalid JSON input");
  }
  return parsed as Record<string, unknown>;
}

function normalizeHost(value: string | null) {
  const host = value?.trim().toLowerCase().replace(/\.$/, "").replace(/:\d+$/, "") ?? "";
  return host || undefined;
}

