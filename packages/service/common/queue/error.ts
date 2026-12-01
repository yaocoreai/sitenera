import { ServiceFailure } from "@platform/http/failure.ts";

export type BackgroundReplaySafety = "safe" | "idempotent" | "manual";

export class RetryableBackgroundError extends Error {
  readonly retryAt?: string;
  constructor(
    message: string,
    options: Readonly<{ retryAt?: string; cause?: unknown }> = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "RetryableBackgroundError";
    this.retryAt = options.retryAt;
  }
}

export class PermanentBackgroundError extends Error {
  constructor(message: string, options: Readonly<{ cause?: unknown }> = {}) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "PermanentBackgroundError";
  }
}

export class InvalidBackgroundPayloadError extends PermanentBackgroundError {
  constructor(message: string, options: Readonly<{ cause?: unknown }> = {}) {
    super(message, options);
    this.name = "InvalidBackgroundPayloadError";
  }
}

export class JobIdempotencyConflictError extends Error {
  readonly jobKey: string;
  readonly idempotencyKey: string;

  constructor(jobKey: string, idempotencyKey: string) {
    super(`Job idempotencyKey is already bound to a different intent: ${jobKey}`);
    this.name = "JobIdempotencyConflictError";
    this.jobKey = jobKey;
    this.idempotencyKey = idempotencyKey;
  }
}

export class BackgroundInterruptionError extends Error {
  constructor(
    message = "Background execution was interrupted",
    options: Readonly<{ cause?: unknown }> = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "BackgroundInterruptionError";
  }
}

export type BackgroundExecutionOutcome =
  | Readonly<{ kind: "completed" }>
  | Readonly<{ kind: "retry"; retryAt?: string; error: Error }>
  | Readonly<{ kind: "failed"; error: Error }>
  | Readonly<{ kind: "interrupted"; error: Error }>
  | Readonly<{ kind: "unknown-outcome"; error: Error }>;

export function classifyBackgroundError(
  error: unknown,
  replaySafety: BackgroundReplaySafety,
): BackgroundExecutionOutcome {
  const normalized = error instanceof Error ? error : new Error(String(error));
  if (
    normalized instanceof BackgroundInterruptionError ||
    normalized.name === "AbortError"
  )
    return { kind: "interrupted", error: normalized };
  if (normalized instanceof PermanentBackgroundError)
    return { kind: "failed", error: normalized };
  if (normalized instanceof RetryableBackgroundError)
    return { kind: "retry", retryAt: normalized.retryAt, error: normalized };
  if (normalized instanceof ServiceFailure) return classifyServiceFailure(normalized, replaySafety);
  if (replaySafety === "manual")
    return { kind: "unknown-outcome", error: normalized };
  return { kind: "retry", error: normalized };
}

function classifyServiceFailure(
  error: ServiceFailure,
  replaySafety: BackgroundReplaySafety,
): BackgroundExecutionOutcome {
  if (error.status === 499) return { kind: "interrupted", error };
  if (error.status === 408 || error.status === 429 || error.status === 503) {
    return { kind: "retry", error };
  }
  if (error.status >= 400 && error.status < 500) return { kind: "failed", error };
  return replaySafety === "manual"
    ? { kind: "unknown-outcome", error }
    : { kind: "retry", error };
}

export function assertBackgroundReplaySafety(value: unknown, key: string) {
  if (value !== "safe" && value !== "idempotent" && value !== "manual")
    throw new TypeError(`Invalid Background replay safety for ${key}`);
}

export function backgroundReplaySafety(
  value: unknown,
  key: string,
): BackgroundReplaySafety {
  assertBackgroundReplaySafety(value, key);
  return value as BackgroundReplaySafety;
}

export function storedReplaySafety(value: unknown): BackgroundReplaySafety {
  return value === "safe" || value === "idempotent" || value === "manual"
    ? value
    : "manual";
}

export function backgroundErrorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000);
}

export { isWorkersPlatformLimitError } from "@platform/queue/workers-limit.ts";
