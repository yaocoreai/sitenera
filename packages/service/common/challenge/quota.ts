import type { Cache } from "@platform/cache/contracts.ts";
import type { RequestContext } from "../route/controller.ts";
import { resolveClientIp } from "../geo/service.ts";
import { ChallengeRateLimitError } from "./errors.ts";

const windowMs = 120_000;

export const publicChallengeQuota = Object.freeze({
  windowMs,
  issue: 60,
  refresh: 30,
});

type PublicChallengeAction = keyof Omit<typeof publicChallengeQuota, "windowMs">;

export function publicChallengeQuotaSubject(ipAddress: string | undefined) {
  return ipAddress ?? "unknown";
}

export function publicChallengeClientKey(ipAddress: string | undefined, userAgent: string | null) {
  const agent = userAgent?.trim() || "unknown";
  const key = `${publicChallengeQuotaSubject(ipAddress)}:${agent}`;
  return key.length <= 2_048 ? key : key.slice(0, 2_048);
}

export function challengeQuotaSubject(ctx: RequestContext) {
  return publicChallengeQuotaSubject(resolveClientIp(ctx));
}

export function challengeClientKey(ctx: RequestContext) {
  return publicChallengeClientKey(resolveClientIp(ctx), ctx.headers.get("user-agent"));
}

export async function consumePublicChallengeQuota(
  cache: Cache,
  action: PublicChallengeAction,
  subject: string,
) {
  const now = Date.now();
  const key = await quotaKey(action, subject);
  const current = readQuota(await cache.get(key), now);
  const limit = publicChallengeQuota[action];
  if (current.count >= limit) {
    throw new ChallengeRateLimitError(Math.max(1, Math.ceil((current.resetAt - now) / 1_000)));
  }
  const next = { count: current.count + 1, resetAt: current.resetAt };
  await cache.put(key, JSON.stringify(next), {
    expirationTtl: Math.max(1, Math.ceil((next.resetAt - now) / 1_000)),
  });
}

async function quotaKey(action: PublicChallengeAction, subject: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${action}:${subject}`)),
  );
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `challenge:public:${action}:${hex}`;
}

function readQuota(raw: string | null, now: number) {
  const parsed = parseQuota(raw);
  if (parsed && parsed.resetAt > now) return parsed;
  return { count: 0, resetAt: now + windowMs };
}

function parseQuota(raw: string | null) {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as { count?: unknown; resetAt?: unknown };
  if (!Number.isSafeInteger(record.count) || (record.count as number) < 0) return undefined;
  if (!Number.isSafeInteger(record.resetAt)) return undefined;
  return { count: record.count as number, resetAt: record.resetAt as number };
}
