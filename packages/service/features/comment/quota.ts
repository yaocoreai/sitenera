import type { Cache } from "@platform/cache/contracts.ts";
import { CommentRateLimitError } from "./errors.ts";
import type { CommentQuotaSettings } from "./settings.ts";

export async function consumeCommentQuota(
  cache: Cache,
  quota: CommentQuotaSettings,
  subject: string,
  limit: number,
) {
  const now = Date.now();
  const key = await quotaKey(subject);
  const current = readQuota(await cache.get(key), now, quota.windowSeconds);
  if (current.count >= limit) {
    throw new CommentRateLimitError("Comment rate limit exceeded");
  }
  const next = { count: current.count + 1, resetAt: current.resetAt };
  await cache.put(key, JSON.stringify(next), {
    expirationTtl: Math.max(1, Math.ceil((next.resetAt - now) / 1000)),
  });
}

async function quotaKey(subject: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject)));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `comment:quota:${hex}`;
}

function readQuota(raw: string | null, now: number, windowSeconds: number) {
  const parsed = parseQuota(raw);
  if (parsed && parsed.resetAt > now) return parsed;
  return { count: 0, resetAt: now + windowSeconds * 1000 };
}

function parseQuota(raw: string | null) {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { count?: unknown; resetAt?: unknown };
    if (!Number.isSafeInteger(parsed.count) || (parsed.count as number) < 0) return undefined;
    if (!Number.isSafeInteger(parsed.resetAt)) return undefined;
    return { count: parsed.count as number, resetAt: parsed.resetAt as number };
  } catch {
    return undefined;
  }
}
