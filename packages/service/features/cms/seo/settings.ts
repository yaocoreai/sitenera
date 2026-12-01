type SeoLocaleFillSettings = Readonly<{
  maxRetries: number;
  retryDelayMs: readonly number[];
  removedRetentionMs: number;
  inFlightLimit: number;
  claimWindowMs: number;
  leaseMs: number;
}>;

const seoLocaleFillConfig: SeoLocaleFillSettings = Object.freeze({
  maxRetries: 3,
  retryDelayMs: Object.freeze([5 * 60_000, 15 * 60_000, 60 * 60_000]),
  removedRetentionMs: 7 * 24 * 60 * 60_000,
  inFlightLimit: 8,
  claimWindowMs: 15 * 60_000,
  leaseMs: 5 * 60_000,
});

export function seoLocaleFillSettings(): SeoLocaleFillSettings {
  return seoLocaleFillConfig;
}
