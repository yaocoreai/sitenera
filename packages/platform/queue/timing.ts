export const BACKGROUND_HEARTBEAT_MS = 60_000;

export const BACKGROUND_LEASE_MS = 15 * 60_000;

export const BACKGROUND_DISPATCH_STALE_MS = 2 * 60_000;

export const BACKGROUND_BACKOFF_BASE_MS = 5_000;

export const BACKGROUND_BACKOFF_CAP_MS = 60 * 60_000;

export const BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS = 12 * 60 * 60;

export function clampBackgroundTransportDelaySeconds(delaySeconds: number) {
  if (!Number.isFinite(delaySeconds) || delaySeconds <= 0) return 0;
  return Math.min(
    BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS,
    Math.ceil(delaySeconds),
  );
}

export function backgroundTransportDelaySeconds(
  at: string,
  now = new Date().toISOString(),
): number | undefined {
  const target = Date.parse(at);
  const current = Date.parse(now);
  if (!Number.isFinite(target) || !Number.isFinite(current) || target <= current) return undefined;
  const seconds = Math.ceil((target - current) / 1_000);
  if (seconds > BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS) return undefined;
  return seconds;
}

export function backgroundTransportRetryDelayMs(retryAt: string | undefined, now = Date.now()): number {
  if (!retryAt) return 1_000;
  const timestamp = Date.parse(retryAt);
  if (!Number.isFinite(timestamp)) return 1_000;
  const delayMs = timestamp - now;
  if (delayMs <= 0) return 0;
  return clampBackgroundTransportDelaySeconds(delayMs / 1_000) * 1_000;
}

export function backgroundTransportRetry(retryAt: string):
  | Readonly<{ status: "completed" }>
  | Readonly<{ status: "retry"; retryAt: string }> {
  const delayMs = Date.parse(retryAt) - Date.now();
  if (!Number.isFinite(delayMs)) return { status: "completed" };
  if (delayMs / 1_000 > BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS) return { status: "completed" };
  return { status: "retry", retryAt };
}

export const BACKGROUND_SCHEDULE_MAX_ATTEMPTS = 5;

export const BACKGROUND_FAIR_LANE = 25;

export function backgroundLeaseUntil(now: string) {
  return new Date(Date.parse(now) + BACKGROUND_LEASE_MS).toISOString();
}

export function backgroundRetryAvailableAt(input: Readonly<{
  now: string;
  attempt: number;
  retryAt?: string;
}>) {
  if (input.retryAt) {
    const explicit = Date.parse(input.retryAt);
    if (Number.isFinite(explicit)) return new Date(explicit).toISOString();
  }
  const exponent = Math.min(10, Math.max(0, input.attempt - 1));
  const window = Math.min(
    BACKGROUND_BACKOFF_CAP_MS,
    BACKGROUND_BACKOFF_BASE_MS * 2 ** exponent,
  );
  const jitter = Math.floor(Math.random() * (window + 1));
  return new Date(Date.parse(input.now) + jitter).toISOString();
}
