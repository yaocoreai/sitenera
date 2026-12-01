import { cmsEntryExists, cmsSiteOwnerId, resolveRequestSite } from "../cms/service.ts";
import { normalizeAnalyticsPath } from "./path.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { CryptoService } from "../../common/crypto/contracts.ts";
import { analyticsChannels, classifyAnalyticsChannel, classifyAnalyticsClient, siteTrafficDataset } from "./dataset.ts";
import type { ServiceMode } from "../../common/app/context.ts";
import { analyticsVisitorCookie, scopedAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import { analyticsConsentCookieName } from "./consent.ts";
import { analyticsCollectAllowed } from "./gate.ts";
import { analyticsCountry, normalizeAnalyticsRegion } from "./place.ts";
import { readAnalyticsSettings } from "./settings.ts";
import { analyticsDayNumber, localDay, localHour } from "./time.ts";

const visitorCookieMaxAge = 400 * 24 * 60 * 60;

export type AnalyticsCollectInput = Readonly<{
  host: string;
  mode?: ServiceMode;
  userAgent: string | null;
  country: string;
  euCountry?: boolean;
  region?: string;
  preview: boolean;
  bot: boolean;
  scopeVisitorCookie?: boolean;
  cookies: Readonly<{
    get(name: string): string | undefined;
    set(name: string, value: string, options?: { path?: string; httpOnly?: boolean; maxAge?: number; sameSite?: "lax" }): void;
    clear?(name: string, options?: { path?: string }): void;
  }>;
  body: Readonly<{
    nonce: string;
    sessionId: string;
    pageviewId: string;
    path: string;
    entryId?: string;
    pageSequence: number;
    engagementMs: number;
    engaged: number;
    source: string;
    medium: string;
    campaign: string;
    referrerHost: string;
    clickId: boolean;
    locale: string;
    sessionStartDay: string;
    sessionStartedAt: number;
    channel: string;
    leave: boolean;
    kind?: string;
    action?: string;
    screen?: number;
    metric?: number;
  }>;
}>;

export type AnalyticsCollectResult =
  | Readonly<{ status: "ignored" }>
  | Readonly<{ status: "accepted"; sessionStartDay: string; sessionStartedAt: number; source: string; medium: string; campaign: string; channel: string }>;

export async function collectAnalyticsHit(
  database: Database,
  telemetry: TelemetryEngine,
  cache: Cache,
  crypto: CryptoService,
  input: AnalyticsCollectInput,
): Promise<AnalyticsCollectResult> {
  if (input.preview || input.bot) return { status: "ignored" };
  const path = normalizeAnalyticsPath(input.body.path);
  if (!path) return { status: "ignored" };
  if (!isId(input.body.sessionId) || !isId(input.body.pageviewId) || !isId(input.body.nonce)) {
    throw new AnalyticsCollectError("Invalid analytics payload");
  }
  const [site, settings] = await Promise.all([
    resolveRequestSite(database, cache, { ...(input.mode ? { mode: input.mode } : {}), host: input.host }),
    readAnalyticsSettings(database, cmsSiteOwnerId, cache),
  ]);
  if (!site) return { status: "ignored" };
  const consentCookie = input.cookies.get(analyticsConsentCookieName);
  const legacyCookie = input.cookies.get(analyticsVisitorCookie.name);
  const scopedCookie = input.cookies.get(scopedAnalyticsVisitorCookie.name);
  if (!analyticsCollectAllowed({
    country: input.country,
    region: input.region,
    ...(input.euCountry ? { eu: true } : {}),
  }, site.consentEnabled, site.consentVersion, consentCookie)) {
    input.cookies.clear?.(analyticsVisitorCookie.name);
    if (scopedCookie) input.cookies.clear?.(scopedAnalyticsVisitorCookie.name, { path: scopedAnalyticsVisitorCookie.path });
    return { status: "ignored" };
  }
  const nonceKey = `analytics:${cmsSiteOwnerId}:${input.body.nonce}`;
  if (await cache.get(nonceKey)) return { status: "ignored" };
  await cache.put(nonceKey, "1", { expirationTtl: 15 * 60 });
  let sessionStartDay = "";
  let sessionStartedAt = 0;
  let source = "";
  let medium = "";
  let campaign = "";
  let channel = "";
  let visitorCookieValue: string | undefined;
  let maxAge = visitorCookieMaxAge;
  const scopedIdentity = readVisitorIdentity(scopedCookie);
  try {
    const persisted = scopedIdentity ?? readVisitorIdentity(legacyCookie);
    const identified = persisted ?? { id: globalThis.crypto.randomUUID(), firstSeen: new Date() };
    const receivedAt = new Date();
    const day = localDay(receivedAt, settings.timezone);
    const echoedStart = /^\d{4}-\d{2}-\d{2}$/.test(input.body.sessionStartDay) ? input.body.sessionStartDay : "";
    const behavior = analyticsBehavior(input.body.kind ?? "");
    const firstPage = input.body.pageSequence === 1 && !behavior;
    const opening = firstPage && input.body.engagementMs <= 0 && input.body.engaged !== 1 && !input.body.leave;
    sessionStartDay = opening ? day : echoedStart;
    const echoedStartAt = validSessionStartedAt(input.body.sessionStartedAt, receivedAt.getTime());
    sessionStartedAt = opening ? receivedAt.getTime() : echoedStartAt;
    const classified = classifyAnalyticsChannel({
      source: input.body.source,
      medium: input.body.medium,
      referrerHost: firstPage ? input.body.referrerHost : "",
      clickId: firstPage && input.body.clickId,
      siteHosts: site.hosts,
    });
    const acquisition = firstPage
      ? { ...classified, campaign: clip(input.body.campaign) }
      : {
        source: input.body.source.trim().slice(0, 255) || classified.source,
        medium: clip(input.body.medium) || classified.medium,
        campaign: clip(input.body.campaign),
        channel: knownChannel(input.body.channel) ? input.body.channel : classified.channel,
      };
    const client = classifyAnalyticsClient(input.userAgent);
    const event = behavior
      ? behavior
      : input.body.leave || input.body.engagementMs > 0 || (input.body.pageSequence === 1 && input.body.engaged === 1)
        ? "engagement"
        : "page_view";
    source = acquisition.source;
    medium = acquisition.medium;
    campaign = acquisition.campaign;
    channel = acquisition.channel;
    const [entryId, visitorHash] = await Promise.all([
      knownEntryId(database, cache, input.body.entryId ?? ""),
      crypto.digest(identified.id, { domain: "analytics-identity", purpose: "visitor" }),
    ]);
    await telemetry.write(siteTrafficDataset, [{
      timestamp: receivedAt,
      index: cmsSiteOwnerId,
      strings: {
        event,
        visitorHash,
        sessionId: input.body.sessionId,
        pageviewId: input.body.pageviewId,
        path,
        entryId,
        source: acquisition.source,
        medium: acquisition.medium,
        campaign: acquisition.campaign,
        channel: acquisition.channel,
        device: client.device,
        browser: client.browser,
        country: analyticsCountry(input.country),
        referrerHost: input.body.pageSequence === 1 ? clipHost(input.body.referrerHost) : "",
        domainHost: site.host,
        locale: normalizeLocale(input.body.locale),
        os: client.os,
        action: behavior ? clip(input.body.action ?? "") : "",
        region: normalizeAnalyticsRegion(input.region ?? "", analyticsCountry(input.country)),
      },
      numbers: {
        engagementMs: behavior ? 0 : Math.max(0, Math.min(input.body.engagementMs, 3_600_000)),
        pageSequence: input.body.pageSequence,
        newVisitor: event === "page_view" && identified.firstSeen <= receivedAt && localDay(identified.firstSeen, settings.timezone) === day ? 1 : 0,
        engaged: behavior ? 0 : input.body.engaged === 1 ? 1 : 0,
        sessionStartedAt,
        hour: localHour(receivedAt, settings.timezone),
        screen: (input.body.screen ?? 0) >= 1 && (input.body.screen ?? 0) <= 4 ? input.body.screen ?? 0 : 0,
        metric: behavior ? Math.max(0, Math.min(input.body.metric ?? 0, 600_000)) : 0,
        day: analyticsDayNumber(day),
        sessionStartDay: analyticsDayNumber(sessionStartDay),
      },
    }]);
    if ((event === "page_view" && !persisted) || (input.scopeVisitorCookie && persisted && !scopedIdentity)) {
      visitorCookieValue = `${identified.id}.${identified.firstSeen.toISOString()}`;
      if (persisted) {
        const ageSeconds = Math.max(0, Math.floor((receivedAt.getTime() - persisted.firstSeen.getTime()) / 1000));
        maxAge = Math.max(1, visitorCookieMaxAge - ageSeconds);
      }
    }
  } catch (error) {
    try {
      await cache.delete(nonceKey);
    } catch {
      /* A failed delete can leave the nonce; the original write error still propagates. */
    }
    throw error;
  }
  if (visitorCookieValue) {
    const cookie = input.scopeVisitorCookie ? scopedAnalyticsVisitorCookie : analyticsVisitorCookie;
    input.cookies.set(cookie.name, visitorCookieValue, { path: cookie.path, httpOnly: true, maxAge, sameSite: "lax" });
  }
  if (input.scopeVisitorCookie && legacyCookie && (scopedIdentity || visitorCookieValue)) {
    input.cookies.clear?.(analyticsVisitorCookie.name);
  }
  return {
    status: "accepted",
    sessionStartDay,
    sessionStartedAt,
    source,
    medium,
    campaign,
    channel,
  };
}

function validSessionStartedAt(value: number, receivedAt: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > receivedAt + 60_000) return 0;
  return value;
}

function readVisitorIdentity(cookie: string | undefined) {
  const separator = cookie?.indexOf(".") ?? -1;
  const id = separator > 0 ? cookie?.slice(0, separator) : undefined;
  const issuedAt = new Date(separator > 0 ? cookie?.slice(separator + 1) ?? "" : "");
  if (id && isId(id) && Number.isFinite(issuedAt.getTime())) return { id, firstSeen: issuedAt };
}

function normalizeLocale(value: string) {
  const locale = value.trim().toLowerCase();
  return /^[a-z0-9-]{2,35}$/.test(locale) ? locale : "unknown";
}

const analyticsBehaviors = new Set(["click", "external", "copy", "share", "download", "video", "scroll", "search", "search-empty", "search-click", "conversion", "feature", "vital", "error"]);

function analyticsBehavior(value: string) {
  return analyticsBehaviors.has(value) ? value : "";
}

function clip(value: string) {
  return value.trim().slice(0, 100);
}

function clipHost(value: string) {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  return /^[a-z0-9.-]{1,255}$/.test(host) ? host : "";
}

function knownChannel(value: string) {
  return (analyticsChannels as readonly string[]).includes(value);
}

async function knownEntryId(database: Database, cache: Cache, value: string) {
  const id = value.trim();
  if (!isId(id)) return "";
  return await cmsEntryExists(database, cache, id) ? id : "";
}

function isId(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value);
}

export class AnalyticsCollectError extends Error {}
