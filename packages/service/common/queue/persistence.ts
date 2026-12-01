import type { TableQuery } from "@platform/database/builder.ts";
import type { DatabaseResult } from "@platform/capability/contracts.ts";
import { QueueBatchSendError, unconfirmedQueueBatchMessages, type QueueBatchMessage, type QueueProducer } from "@platform/queue/transport.ts";
import { PermanentBackgroundError, backgroundErrorMessage, isWorkersPlatformLimitError } from "./error.ts";

export { backgroundErrorMessage, isWorkersPlatformLimitError };
import {
  BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS,
  backgroundLeaseUntil,
} from "@platform/queue/timing.ts";

export const BACKGROUND_SEND_RETRY_LIMIT = 2;
export const BACKGROUND_SEND_RETRY_DELAY_MS = 1_000;

export function encodeBackgroundPayload(payload: unknown) {
  const value = JSON.stringify(payload);
  if (
    value === undefined ||
    new TextEncoder().encode(value).byteLength > 1024 * 1024
  )
    throw new PermanentBackgroundError("Invalid Background payload");
  return value;
}

export function ownedRunningAttempt(record: TableQuery<Readonly<Record<string, unknown>>>, attemptId: string) {
  const owned = record.where("status", "running").where("current_attempt_id", attemptId);
  return {
    record: owned,
    async extendLease() {
      const now = new Date().toISOString();
      const result = await owned.update({ lease_until: backgroundLeaseUntil(now), updated_at: now }).run();
      return Boolean(result.rowsWritten);
    },
  };
}

export function claimedAttemptNumber(result: DatabaseResult | undefined) {
  const row = result?.results?.[0] as { attempt_count?: unknown } | undefined;
  const value = Number(row?.attempt_count);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("Claimed Attempt count was not returned");
  return value;
}

export async function resolveClaimedAttemptNumber(
  claimed: DatabaseResult | undefined,
  readAgain: () => Promise<{ attempt_count?: unknown } | null>,
) {
  try {
    return claimedAttemptNumber(claimed);
  } catch (error) {
    const again = await readAgain();
    const value = Number(again?.attempt_count);
    if (!Number.isSafeInteger(value) || value < 1) throw error;
    return value;
  }
}

export type QueueSendRetryOptions = Readonly<{ retryDelayMs?: number }>;

export function isPermanentQueueSendError(error: unknown) {
  const cause = error instanceof QueueBatchSendError ? error.cause : error;
  if (cause instanceof PermanentBackgroundError) return true;
  const message = backgroundErrorMessage(error);
  return (
    message.includes("runtime is closed") ||
    message.includes("is not configured") ||
    isWorkersPlatformLimitError(error)
  );
}

export async function sendQueueMessage(
  transport: QueueProducer,
  body: unknown,
  options?: Readonly<{ queueKey?: string; delaySeconds?: number }>,
  retry?: QueueSendRetryOptions | false,
): Promise<void> {
  if (retry === false) return transport.send(body, options);
  await sendWithRetries(() => transport.send(body, options), retry?.retryDelayMs);
}

export async function sendQueueBatch(
  transport: QueueProducer,
  messages: readonly QueueBatchMessage[],
  retry?: QueueSendRetryOptions | false,
): Promise<void> {
  if (!messages.length) return;
  if (transport.sendBatch) {
    if (retry === false) return transport.sendBatch(messages);
    const sendBatch = transport.sendBatch.bind(transport);
    let pending = messages;
    await sendWithRetries(async () => {
      try {
        await sendBatch(pending);
      } catch (error) {
        pending = unconfirmedQueueBatchMessages(error, pending);
        throw error instanceof QueueBatchSendError
          ? error
          : new QueueBatchSendError(pending, error);
      }
    }, retry?.retryDelayMs);
    return;
  }
  for (const [index, message] of messages.entries()) {
    const { body, ...options } = message;
    try {
      await sendQueueMessage(transport, body, options, retry);
    } catch (error) {
      throw new QueueBatchSendError(messages.slice(index), error);
    }
  }
}

async function sendWithRetries(send: () => Promise<void>, retryDelayMs?: number) {
  const delayMs = retryDelayMs ?? BACKGROUND_SEND_RETRY_DELAY_MS;
  const attempts = BACKGROUND_SEND_RETRY_LIMIT + 1;
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await send();
      return;
    } catch (error) {
      last = error;
      if (isPermanentQueueSendError(error) || attempt === attempts - 1) throw error;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw last;
}

export function backgroundDelaySeconds(
  at: string,
  now = new Date().toISOString(),
) {
  const target = Date.parse(at);
  const current = Date.parse(now);
  if (!Number.isFinite(target) || !Number.isFinite(current))
    throw new TypeError(`Invalid Background timestamp: ${at}`);
  const seconds = Math.max(0, Math.ceil((target - current) / 1_000));
  if (seconds > BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS)
    throw new Error(
      `Direct Job runAt exceeds the ${BACKGROUND_TRANSPORT_DELAY_CAP_SECONDS} second transport delay`,
    );
  return seconds;
}
