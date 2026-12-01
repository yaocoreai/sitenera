import type { TableQuery } from "@platform/database/builder.ts";
import { BACKGROUND_HEARTBEAT_MS } from "@platform/queue/timing.ts";
import type { Schema } from "@platform/schema/index.ts";
import { unreadableInstant } from "./instant.ts";

export type CompatibleBackgroundPayloads<T> = Readonly<Record<number, Schema<unknown, T>>>;

export function validateCompatibleBackgroundPayloads<T>(
  key: string,
  currentVersion: number,
  payloads: CompatibleBackgroundPayloads<T> | undefined,
) {
  if (!payloads) return undefined;
  for (const [keyVersion, schema] of Object.entries(payloads)) {
    const version = Number(keyVersion);
    if (!Number.isSafeInteger(version) || version < 1 || String(version) !== keyVersion ||
        version === currentVersion || typeof schema?.safeParse !== "function") {
      throw new TypeError(`Invalid compatible payload version for ${key}: ${keyVersion}`);
    }
  }
  return Object.freeze({ ...payloads });
}

export async function deferIncompatibleBackgroundDelivery(
  record: TableQuery<Readonly<Record<string, unknown>>>,
  now: string,
  message: string,
) {
  const retryAt = new Date(Date.parse(now) + BACKGROUND_HEARTBEAT_MS).toISOString();
  await record
    .whereIn("status", ["recorded", "dispatch_failed", "dispatching", "dispatched", "consume_failed"])
    .updateRaw(
      "status='consume_failed',dispatch_claim_id=null,available_at=?,updated_at=?,error_message=?",
      retryAt, now, message,
    )
    .whereRaw(`(available_at<=? or ${unreadableInstant("available_at")})`, now)
    .run();
}
