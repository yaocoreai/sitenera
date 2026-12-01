import { orm } from "@platform/database/builder.ts";
export function paymentRetryDeadline(windowMs: number, now = Date.now()): string {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1 || windowMs > 365 * 24 * 60 * 60 * 1000) throw new TypeError("Invalid payment retry window");
  return new Date(now + windowMs).toISOString();
}

export function paymentRetryAllowed(input: Readonly<{ deadline: string | null; createdAt: string; windowMs: number; now?: number }>): boolean {
  if (!input.deadline || !Number.isSafeInteger(input.windowMs) || input.windowMs < 1 || input.windowMs > 365 * 24 * 60 * 60 * 1000) return false;
  const expires = Date.parse(input.deadline);
  const created = Date.parse(input.createdAt);
  const now = input.now ?? Date.now();
  return Number.isFinite(expires) && Number.isFinite(created) && Number.isFinite(now) && now >= created && now < Math.min(expires, created + input.windowMs);
}
import type { Database } from "@platform/capability/contracts.ts";


export async function capPaymentRetryDeadline(database: Database, input: Readonly<{ operationId: string; createdAt: string; windowMs: number }>): Promise<string | null> {
  const created = Date.parse(input.createdAt);
  if (!Number.isFinite(created)) return null;
  const deadline = paymentRetryDeadline(input.windowMs, created);
  const db = orm(database);
  await db
    .table("payment_operation")
    .where("id", input.operationId)
    .whereNotNull("retry_until")
    .where("retry_until", ">", deadline)
    .update({ retry_until: deadline })
    .run();
  const row = await db
    .table("payment_operation")
    .select("retry_until")
    .where("id", input.operationId)
    .first<{ retry_until: string | null }>();
  return row?.retry_until ?? null;
}
