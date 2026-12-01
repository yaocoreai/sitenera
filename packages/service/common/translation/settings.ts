type TranslationSettings = Readonly<{
  maxRetries: number;
  retryDelayMs: readonly number[];
  removedRetentionMs: number;
  scanLimit: number;
  inFlightLimit: number;
  queuedMs: number;
  modelTimeoutMs: number;
  leaseMs: number;
  sourceCacheTtl: number;
  recordCacheTtl: number;
}>;

const defaults: TranslationSettings = Object.freeze({
  maxRetries: 3,
  retryDelayMs: Object.freeze([5 * 60_000, 15 * 60_000, 60 * 60_000]),
  removedRetentionMs: 7 * 24 * 60 * 60_000,
  scanLimit: 100,
  inFlightLimit: 8,
  queuedMs: 15 * 60_000,
  modelTimeoutMs: 3 * 60_000,
  leaseMs: 5 * 60_000,
  sourceCacheTtl: 300,
  recordCacheTtl: 300,
});

let translationConfig: TranslationSettings = defaults;

export function translationSettings(): TranslationSettings {
  return translationConfig;
}

export function configureTranslationSettings(overrides: Partial<TranslationSettings>): void {
  translationConfig = Object.freeze({ ...translationConfig, ...overrides });
}
