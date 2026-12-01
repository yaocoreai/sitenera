import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { assertMoney, type Payment, type Refund, type RefundStatus } from "./contracts.ts";
import { paymentPublishEventJob } from "./events.ts";
import { dispatchPaymentJob } from "./dispatch.ts";
import type { PaymentSourceSettings } from "./registry.ts";
import { capPaymentRetryDeadline, paymentRetryAllowed, paymentRetryDeadline } from "./retry-window.ts";
import { paymentSubjectIdentity } from "./subject-identity.ts";

type RefundInput = Parameters<Payment["createRefund"]>[0];
type ChargeRow = Readonly<{
  id: string; driver: string; account: string; mode: string; provider_charge_id: string;
  amount: number; currency: string; status: string; subject_kind: string; subject_id: string;
  reference_kind: string; reference_id: string;
}>;
type RefundRow = Readonly<{
  id: string; charge_id: string; amount: number; currency: string; status: RefundStatus;
  version: number; provider_refund_id: string | null;
}>;
type OperationRow = Readonly<{ id: string; object_id: string; fingerprint: string; provider_idempotency_key: string; retry_until: string | null; created_at: string; status: string }>;
export type RefundExpectation = Readonly<{ chargeId: string; amount: number; currency: string; mode: "test" | "live"; refundId?: string }>;
export type RefundDriver = Readonly<{
  getAccount(): Promise<Readonly<Record<string, unknown>>>;
  createRefund(input: { chargeId: string; amount: number; currency: string; idempotencyKey: string; refundId: string; subjectIdentity: string }): Promise<Readonly<Record<string, unknown>>>;
  findRefundInHistory?(chargeId: string, refundId: string): Promise<Readonly<Record<string, unknown>>>;
  normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation): Readonly<{ id: string | null; status: "pending" | "succeeded" | "failed" }>;
}>;
type Dependencies = Readonly<{
  database: Database;
  config: Config;
  queue: Queue;
  retryWindowMs(key: string): number;
  singleRefundPerCharge?(key: string): boolean;
  refundReplaySafety?(key: string): "idempotent" | "manual";
  parseSourceSettings(key: string, value: Readonly<Record<string, unknown>>): PaymentSourceSettings;
  resolveDriver(input: { key: string; settings: PaymentSourceSettings }): Promise<RefundDriver>;
}>;

export function validateRefundInput(input: RefundInput): void {
  if (!input || typeof input.chargeId !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.chargeId) ||
    typeof input.idempotencyKey !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.idempotencyKey)) throw new TypeError("Invalid refund identity");
  if (input.actor !== undefined && (typeof input.actor !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.actor))) throw new TypeError("Invalid refund actor");
  if (input.amount !== undefined) assertMoney(input.amount);
}

export function createRefundService(deps: Dependencies) {
  const db = deps.database;
  const readRow = (id: string) => orm(db)
    .table("payment_refund")
    .select("id", "charge_id", "amount", "currency", "status", "version", "provider_refund_id")
    .where("id", id)
    .first<RefundRow>();
  const getRefund = async (id: string): Promise<Refund | null> => {
    const row = await readRow(id);
    return row ? { id: row.id, chargeId: row.charge_id, amount: { amount: Number(row.amount), currency: row.currency }, status: row.status, version: Number(row.version) } : null;
  };
  return Object.freeze({
    getRefund,
    async createRefund(input: RefundInput): Promise<Refund> {
      input = structuredClone(input);
      validateRefundInput(input);
      const queries = orm(db);
      const charge = await queries
        .table("payment_charge")
        .as("c")
        .project(
          expr.col("c.id"),
          expr.col("c.driver"),
          expr.col("c.account"),
          expr.col("c.mode"),
          expr.col("c.provider_charge_id"),
          expr.col("c.amount"),
          expr.col("c.currency"),
          expr.col("c.status"),
          expr.col("k.subject_kind"),
          expr.col("k.subject_id"),
          expr.col("k.reference_kind"),
          expr.col("k.reference_id"),
        )
        .join("payment_checkout", "k", expr.eq(expr.col("k.id"), expr.col("c.checkout_id")))
        .where(expr.eq(expr.col("c.id"), input.chargeId))
        .first<ChargeRow>();
      if (!charge || charge.status !== "succeeded") throw new Error("Payment charge cannot be refunded");
      if (charge.mode !== "test" && charge.mode !== "live") throw new Error("Payment driver is not supported");
      const record = await deps.config.get(`payment.driver.${charge.driver}`);
      const value = record?.value;
      if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment driver is not configured");
      const settings = deps.parseSourceSettings(charge.driver, value as Readonly<Record<string, unknown>>);
      if (settings.accountId !== charge.account || settings.mode !== charge.mode) throw new Error("Payment source configuration changed");
      const fingerprint = JSON.stringify([input.chargeId, input.amount?.amount ?? null, input.amount?.currency ?? null, input.actor ?? null]);
      const findOperation = () => orm(db)
        .table("payment_operation")
        .select(
          "id",
          "object_id",
          "fingerprint",
          "provider_idempotency_key",
          "retry_until",
          "created_at",
          "status",
        )
        .where("kind", "refund")
        .where("idempotency_key", input.idempotencyKey)
        .first<OperationRow>();
      let operation = await findOperation();
      let driver: RefundDriver | undefined;
      if (operation && operation.fingerprint !== fingerprint) throw new Error("Payment idempotency key conflict");
      if (input.amount && input.amount.currency !== charge.currency) throw new Error("Refund currency does not match charge");
      if (!operation) {
        driver = await deps.resolveDriver({ key: charge.driver, settings });
        const singleRefund = deps.singleRefundPerCharge?.(charge.driver) === true;
        const queries = orm(db);
        const remaining = await queries
          .table("payment_charge")
          .project({
            expression: expr.subtract(
              expr.subtract(expr.col("amount"), expr.col("refunded_amount")),
              expr.col("refund_reserved"),
            ),
            as: "remaining",
          })
          .where(expr.eq(expr.col("id"), charge.id))
          .first<{ remaining: number }>();
        const amount = input.amount?.amount ?? Number(remaining?.remaining);
        if (!Number.isSafeInteger(amount) || amount < 1) {
          const concurrent = await findOperation();
          if (!concurrent) throw new Error("Refund exceeds available amount");
          if (concurrent.fingerprint !== fingerprint) throw new Error("Payment idempotency key conflict");
          const saved = await getRefund(concurrent.object_id);
          if (!saved) throw new Error("Payment refund record is missing");
          return saved;
        }
        const refundId = crypto.randomUUID();
        const operationId = crypto.randomUUID();
        const replaySafety = deps.refundReplaySafety?.(charge.driver) ?? "idempotent";
        const providerKey = `sitenera-${replaySafety === "manual" ? "manual-" : ""}refund-${operationId}`;
        const now = new Date().toISOString();
        const retryUntil = replaySafety === "manual" ? null : paymentRetryDeadline(deps.retryWindowMs(charge.driver), Date.parse(now));
        const job = await deps.queue.prepare({ job: paymentPublishEventJob, payload: { event: "payment.refund.updated", data: {
          objectId: refundId, version: 1, subject: { kind: charge.subject_kind, id: charge.subject_id },
          reference: { kind: charge.reference_kind, id: charge.reference_id },
        } } });
        let created = false;
        try {
          const queries = orm(db);
          await db.batch([
            queries
              .table("payment_charge")
              .where(
                expr.all(
                  expr.eq(expr.col("id"), charge.id),
                  expr.eq(expr.col("status"), "succeeded"),
                  expr.gte(
                    expr.subtract(
                      expr.subtract(expr.col("amount"), expr.col("refunded_amount")),
                      expr.col("refund_reserved"),
                    ),
                    amount,
                  ),
                  expr.any(
                    expr.eq(singleRefund ? 1 : 0, expr.number(0)),
                    expr.all(
                      expr.eq(expr.col("refunded_amount"), expr.number(0)),
                      expr.eq(expr.col("refund_reserved"), expr.number(0)),
                    ),
                  ),
                ),
              )
              .update({
                refund_reserved: expr.add(expr.col("refund_reserved"), amount),
                refund_reservation_token: operationId,
                updated_at: now,
              })
              .statement(),
            queries
              .table("payment_refund")
              .insertUsing(
                [
                  "id",
                  "driver",
                  "account",
                  "mode",
                  "charge_id",
                  "amount",
                  "currency",
                  "status",
                  "version",
                  "created_at",
                  "updated_at",
                ],
                "select ?,?,?,?,?,?,?,'pending',1,?,? from payment_charge c where c.id=? and c.refund_reservation_token=?",
                refundId,
                charge.driver,
                charge.account,
                charge.mode,
                charge.id,
                amount,
                charge.currency,
                now,
                now,
                charge.id,
                operationId,
              )
              .statement(),
            queries
              .table("payment_operation")
              .insertValues(
                [
                  "id",
                  "driver",
                  "account",
                  "mode",
                  "kind",
                  "idempotency_key",
                  "fingerprint",
                  "provider_idempotency_key",
                  "retry_until",
                  "object_id",
                  "status",
                  "actor",
                  "created_at",
                  "updated_at",
                ],
                "(?,?,?,?,'refund',?,?,?,?,(select id from payment_refund where id=?),'pending',?,?,?)",
                operationId,
                charge.driver,
                charge.account,
                charge.mode,
                input.idempotencyKey,
                fingerprint,
                providerKey,
                retryUntil,
                refundId,
                input.actor ?? null,
                now,
                now,
              )
              .statement(),
            queries
              .table("payment_transition")
              .insert({
                id: crypto.randomUUID(),
                object_id: refundId,
                version: 1,
                event_key: "payment.refund.updated",
                publication_job_id: job.receipt.jobId,
                created_at: now,
              })
              .statement(),
            ...job.statements,
          ]);
          created = true;
          operation = { id: operationId, object_id: refundId, fingerprint, provider_idempotency_key: providerKey, retry_until: retryUntil, created_at: now, status: "pending" };
        } catch (error) {
          if (isDatabaseConstraintError(error, "unique", "payment_operation")) {
            operation = await findOperation();
            if (!operation) throw error;
          } else if (isDatabaseConstraintError(error, "not_null", "payment_operation")) {
            operation = await findOperation();
            if (!operation) throw new Error(singleRefund ? "Refund exceeds available amount or provider allows only one refund per charge" : "Refund exceeds available amount");
          } else throw error;
        }
        if (created) await dispatchPaymentJob(deps.queue, job);
      }
      if (operation.fingerprint !== fingerprint) throw new Error("Payment idempotency key conflict");
      const refund = await readRow(operation.object_id);
      if (!refund) throw new Error("Payment refund record is missing");
      if (refund.status === "succeeded" || refund.status === "failed" || refund.provider_refund_id || operation.status === "succeeded") {
        const queries = orm(db);
        await queries
          .table("payment_operation")
          .where("object_id", refund.id)
          .where("kind", "refund")
          .where("idempotency_key", input.idempotencyKey)
          .whereIn("status", ["pending", "unknown"])
          .update({ status: "succeeded", error: null, updated_at: new Date().toISOString() })
          .run();
        return (await getRefund(refund.id))!;
      }
      const manual = operation.retry_until === null && operation.provider_idempotency_key.startsWith("sitenera-manual-refund-");
      if (!manual && deps.refundReplaySafety?.(charge.driver) === "manual") return (await getRefund(refund.id))!;
      driver ??= await deps.resolveDriver({ key: charge.driver, settings });
      const windowMs = manual ? 0 : deps.retryWindowMs(charge.driver);
      const deadline = manual ? null : await capPaymentRetryDeadline(db, { operationId: operation.id, createdAt: operation.created_at, windowMs });
      const retryWindow = { deadline, createdAt: operation.created_at, windowMs };
      if (!manual && !paymentRetryAllowed(retryWindow) && !driver.findRefundInHistory) return (await getRefund(refund.id))!;
      let providerCalled = false;
      let checkingHistory = false;
      try {
        if ((await driver.getAccount()).id !== charge.account) throw new Error("Payment API account mismatch");
        if (manual) {
          const queries = orm(db);
          const claimed = await queries
            .table("payment_operation")
            .where("id", operation.id)
            .where("status", "pending")
            .whereNull("retry_until")
            .update({
              status: "unknown",
              error: "Payment refund outcome could not be confirmed",
              updated_at: new Date().toISOString(),
            })
            .run();
          if (!claimed.rowsWritten) {
            await recordRefundUnknown(deps, refund.id);
            return (await getRefund(refund.id))!;
          }
        }
        const subjectIdentity = await paymentSubjectIdentity(charge.subject_kind, charge.subject_id);
        let response: Readonly<Record<string, unknown>>;
        if (!manual && !paymentRetryAllowed(retryWindow)) {
          if (!driver.findRefundInHistory) return (await getRefund(refund.id))!;
          checkingHistory = true;
          response = await driver.findRefundInHistory(charge.provider_charge_id, refund.id);
        } else {
          providerCalled = true;
          response = await driver.createRefund({ chargeId: charge.provider_charge_id, amount: Number(refund.amount), currency: refund.currency,
            idempotencyKey: operation.provider_idempotency_key, refundId: refund.id, subjectIdentity });
        }
        const result = driver.normalizeRefund(response, { chargeId: charge.provider_charge_id, amount: Number(refund.amount), currency: refund.currency, mode: charge.mode, refundId: refund.id });
        if ((result.id !== null && (typeof result.id !== "string" || !result.id)) || !["pending", "succeeded", "failed"].includes(result.status)) throw new Error("Invalid provider refund response");
        await recordRefundObservation(deps, { refundId: refund.id, providerRefundId: result.id, status: result.status });
        const queries = orm(db);
        await queries
          .table("payment_operation")
          .where("object_id", refund.id)
          .where("kind", "refund")
          .whereIn("status", ["pending", "unknown"])
          .update({ status: "succeeded", error: null, updated_at: new Date().toISOString() })
          .run();
      } catch (error) {
        const retryablePresend = manual && !providerCalled && !isWorkersPlatformLimitError(error);
        if (!retryablePresend) await recordRefundUnknown(deps, refund.id);
        if (isWorkersPlatformLimitError(error)) throw new Error("Payment operation exceeded resource limits");
        if (checkingHistory) {
          await queries.table("payment_operation").where("id", operation.id).whereIn("status", ["pending", "unknown"])
            .update({ error: "Payment refund reconciliation failed" }).run();
        }
        if (retryablePresend) throw error;
      }
      const result = await getRefund(refund.id);
      if (!result) throw new Error("Payment refund record is missing");
      return result;
    },
  });
}


async function recordRefundUnknown(deps: Pick<Dependencies, "database" | "queue">, refundId: string): Promise<void> {
  const db = deps.database;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const queries = orm(db);
    const row = await queries
      .table("payment_refund")
      .as("r")
      .project(
        expr.col("r.id"),
        expr.col("r.status"),
        expr.col("r.version"),
        expr.col("r.provider_refund_id"),
        expr.col("k.subject_kind"),
        expr.col("k.subject_id"),
        expr.col("k.reference_kind"),
        expr.col("k.reference_id"),
        { expression: expr.col("o.status"), as: "operation_status" },
      )
      .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
      .join("payment_checkout", "k", expr.eq(expr.col("k.id"), expr.col("c.checkout_id")))
      .join(
        "payment_operation",
        "o",
        expr.all(
          expr.eq(expr.col("o.object_id"), expr.col("r.id")),
          expr.eq(expr.col("o.kind"), "refund"),
        ),
      )
      .where(expr.eq(expr.col("r.id"), refundId))
      .first<RefundRow & ChargeRow & { operation_status: string }>();
    if (!row) throw new Error("Payment refund is missing");
    if (row.status !== "pending" || row.provider_refund_id || row.operation_status === "succeeded") return;
    const version = Number(row.version) + 1;
    const job = await deps.queue.prepare({ job: paymentPublishEventJob, payload: { event: "payment.refund.updated", data: {
      objectId: row.id, version, subject: { kind: row.subject_kind, id: row.subject_id }, reference: { kind: row.reference_kind, id: row.reference_id },
    } } });
    const now = new Date().toISOString();
    try {
      const queries = orm(db);
      await db.batch([
        queries
          .table("payment_transition")
          .insertValues(
            ["id", "object_id", "version", "event_key", "publication_job_id", "created_at"],
            "(?,(select r.id from payment_refund r where r.id=? and r.version=? and r.status='pending' and r.provider_refund_id is null and exists (select 1 from payment_operation o where o.object_id=r.id and o.kind='refund' and o.status in ('pending','unknown'))),?,'payment.refund.updated',?,?)",
            crypto.randomUUID(),
            row.id,
            row.version,
            version,
            job.receipt.jobId,
            now,
          )
          .statement(),
        queries
          .table("payment_refund")
          .where("id", row.id)
          .where("version", row.version)
          .where("status", "pending")
          .whereNull("provider_refund_id")
          .update({ status: "unknown", version, updated_at: now })
          .statement(),
        queries
          .table("payment_operation")
          .where("object_id", row.id)
          .where("kind", "refund")
          .where("status", "pending")
          .update({ status: "unknown", updated_at: now })
          .statement(),
        ...job.statements,
      ]);
    } catch (error) {
      if (isDatabaseConstraintError(error, "not_null", "payment_transition") && attempt < 2) continue;
      throw error;
    }
    await dispatchPaymentJob(deps.queue, job);
    return;
  }
  throw new Error("Payment refund update conflicted repeatedly");
}

export async function recordRefundObservation(deps: Pick<Dependencies, "database" | "queue">, input: Readonly<{
  refundId: string; providerRefundId: string | null; status: "pending" | "succeeded" | "failed";
}>): Promise<void> {
  const db = deps.database;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const queries = orm(db);
    const row = await queries
      .table("payment_refund")
      .as("r")
      .project(
        expr.col("r.id"),
        expr.col("r.charge_id"),
        expr.col("r.amount"),
        expr.col("r.currency"),
        expr.col("r.status"),
        expr.col("r.version"),
        expr.col("r.provider_refund_id"),
        expr.col("k.subject_kind"),
        expr.col("k.subject_id"),
        expr.col("k.reference_kind"),
        expr.col("k.reference_id"),
      )
      .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
      .join("payment_checkout", "k", expr.eq(expr.col("k.id"), expr.col("c.checkout_id")))
      .where(expr.eq(expr.col("r.id"), input.refundId))
      .first<RefundRow & ChargeRow>();
    if (!row || (input.providerRefundId !== null && !input.providerRefundId)) throw new Error("Payment refund is missing");
    if (row.provider_refund_id && row.provider_refund_id !== input.providerRefundId) throw new Error("Payment refund provider identity mismatch");
    const identityPredicate = input.providerRefundId === null ? "provider_refund_id is null" : "provider_refund_id=?";
    const identityValues = input.providerRefundId === null ? [] : [input.providerRefundId];
    if (row.status === input.status && row.provider_refund_id === input.providerRefundId) {
      const queries = orm(db);
      await queries
        .table("payment_operation")
        .updateRaw("status='succeeded',error=null,updated_at=?")
        .whereRaw(
          `object_id=? and kind='refund' and status in ('pending','unknown') and exists (select 1 from payment_refund where id=? and ${identityPredicate})`,
        )
        .statement(new Date().toISOString(), row.id, row.id, ...identityValues)
        .run();
      return;
    }
    if ((row.status === "succeeded" || row.status === "failed") && row.status === input.status && row.provider_refund_id === null && input.providerRefundId !== null) {
      const queries = orm(db);
      const linked = await queries
        .table("payment_refund")
        .where("id", row.id)
        .where("version", row.version)
        .where("status", row.status)
        .whereNull("provider_refund_id")
        .update({ provider_refund_id: input.providerRefundId, updated_at: new Date().toISOString() })
        .run();
      if (linked.rowsWritten) {
        const queries = orm(db);
        await queries
          .table("payment_operation")
          .where("object_id", row.id)
          .where("kind", "refund")
          .whereIn("status", ["pending", "unknown"])
          .update({ status: "succeeded", error: null, updated_at: new Date().toISOString() })
          .run();
        return;
      }
      continue;
    }
    if (row.status === "succeeded" || row.status === "failed") throw new Error("Payment refund has conflicting terminal status");
    const version = Number(row.version) + 1;
    const job = await deps.queue.prepare({ job: paymentPublishEventJob, payload: { event: "payment.refund.updated", data: {
      objectId: row.id, version, subject: { kind: row.subject_kind, id: row.subject_id }, reference: { kind: row.reference_kind, id: row.reference_id },
    } } });
    const now = new Date().toISOString();
    try {
      const queries = orm(db);
      await db.batch([
        queries
          .table("payment_refund")
          .where("id", row.id)
          .where("version", row.version)
          .whereIn("status", ["pending", "unknown"])
          .update({
            status: input.status,
            provider_refund_id: input.providerRefundId,
            version,
            updated_at: now,
          })
          .statement(),
        queries
          .table("payment_transition")
          .insertValues(
            ["id", "object_id", "version", "event_key", "publication_job_id", "created_at"],
            "(?,case when changes()>0 then ? else null end,?,'payment.refund.updated',?,?)",
            crypto.randomUUID(),
            row.id,
            version,
            job.receipt.jobId,
            now,
          )
          .statement(),
        ...(input.status === "succeeded" ? [queries
          .table("payment_charge")
          .where(expr.eq(expr.col("id"), row.charge_id))
          .update({
            refund_reserved: expr.subtract(expr.col("refund_reserved"), row.amount),
            refunded_amount: expr.add(expr.col("refunded_amount"), row.amount),
            updated_at: now,
          })
          .statement()] : input.status === "failed" ? [queries
            .table("payment_charge")
            .where(expr.eq(expr.col("id"), row.charge_id))
            .update({
              refund_reserved: expr.subtract(expr.col("refund_reserved"), row.amount),
              updated_at: now,
            })
            .statement()] : []),
        queries
          .table("payment_operation")
          .updateRaw("status='succeeded',error=null,updated_at=?")
          .whereRaw(
            `object_id=? and kind='refund' and status in ('pending','unknown') and exists (select 1 from payment_refund where id=? and ${identityPredicate})`,
          )
          .statement(now, row.id, row.id, ...identityValues),
        ...job.statements,
      ]);
    } catch (error) {
      if (isDatabaseConstraintError(error, "not_null", "payment_transition") && attempt < 2) continue;
      throw error;
    }
    await dispatchPaymentJob(deps.queue, job);
    return;
  }
  throw new Error("Payment refund update conflicted repeatedly");
}
