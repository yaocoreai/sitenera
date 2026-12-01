import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import type { Payment } from "./contracts.ts";

export async function retryOtherDriverOperations(deps: Readonly<{ database: Database; payment: Pick<Payment, "createCheckout" | "createRefund" | "cancelSubscription"> }>, now = Date.now()) {
  const before = new Date(now - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_operation")
    .as("o")
    .project(
      expr.col("o.id"),
      expr.col("o.driver"),
      expr.col("o.kind"),
      expr.col("o.status"),
      expr.col("o.object_id"),
      expr.col("o.idempotency_key"),
      expr.col("o.provider_idempotency_key"),
      expr.col("o.fingerprint"),
      expr.col("o.actor"),
      expr.col("o.created_at"),
      expr.col("o.retry_until"),
      expr.col("c.subject_kind"),
      expr.col("c.subject_id"),
      expr.col("c.reference_kind"),
      expr.col("c.reference_id"),
      expr.col("c.purchase_snapshot"),
      expr.col("c.return_url"),
      expr.col("c.cancel_url"),
      { expression: expr.col("r.charge_id"), as: "refund_charge_id" },
    )
    .join(
      "payment_checkout",
      "c",
      expr.all(
        expr.eq(expr.col("o.kind"), "checkout"),
        expr.eq(expr.col("c.id"), expr.col("o.object_id")),
        expr.eq(expr.col("c.driver"), expr.col("o.driver")),
        expr.eq(expr.col("c.account"), expr.col("o.account")),
        expr.eq(expr.col("c.mode"), expr.col("o.mode")),
      ),
      "left",
    )
    .join(
      "payment_refund",
      "r",
      expr.all(
        expr.eq(expr.col("o.kind"), "refund"),
        expr.eq(expr.col("r.id"), expr.col("o.object_id")),
        expr.eq(expr.col("r.driver"), expr.col("o.driver")),
        expr.eq(expr.col("r.account"), expr.col("o.account")),
        expr.eq(expr.col("r.mode"), expr.col("o.mode")),
      ),
      "left",
    )
    .where(
      expr.all(
        expr.ne(expr.col("o.driver"), "stripe"),
        expr.in(expr.col("o.kind"), ["checkout", "refund", "cancel"]),
        expr.in(expr.col("o.status"), ["pending", "unknown"]),
        expr.lt(expr.col("o.updated_at"), before),
      ),
    )
    .orderByExpression(expr.col("o.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      driver: string;
      kind: string;
      status: string;
      object_id: string;
      idempotency_key: string;
      provider_idempotency_key: string;
      fingerprint: string;
      actor: string | null;
      created_at: string;
      retry_until: string | null;
      subject_kind: string | null;
      subject_id: string | null;
      reference_kind: string | null;
      reference_id: string | null;
      purchase_snapshot: string | null;
      return_url: string | null;
      cancel_url: string | null;
      refund_charge_id: string | null;
    }>();
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      const created = Date.parse(row.created_at), deadline = row.retry_until ? Date.parse(row.retry_until) : NaN;
      const manualCheckout = row.retry_until === null && row.kind === "checkout" && row.provider_idempotency_key.startsWith("sitenera-manual-checkout-");
      const unstartedManualCheckout = manualCheckout && row.status === "pending";
      const manualRefund = row.retry_until === null && row.kind === "refund" && row.provider_idempotency_key.startsWith("sitenera-manual-refund-");
      const manualCancellation = row.retry_until === null && row.kind === "cancel" && row.provider_idempotency_key.startsWith("sitenera-manual-cancel-");
      if (manualCheckout && row.status === "unknown") {
        const db = orm(deps.database);
        await db
          .table("payment_checkout")
          .where("id", row.object_id)
          .where("status", "creating")
          .update({
            status: "unknown",
            version: increment("version", 1),
            updated_at: new Date(now).toISOString(),
          })
          .run();
      }
      if (!unstartedManualCheckout && !manualRefund && !manualCancellation && (!Number.isFinite(created) || !Number.isFinite(deadline) || now < created || now >= deadline)) {
        const db = orm(deps.database);
        await db
          .table("payment_operation")
          .where("id", row.id)
          .whereIn("status", ["pending", "unknown"])
          .update({
            error:
              row.retry_until === null
                ? "Payment outcome requires manual reconciliation"
                : "Payment retry window expired; manual reconciliation required",
          })
          .run();
        continue;
      }
      if (row.kind === "refund") {
        const parts: unknown = JSON.parse(row.fingerprint);
        if (!Array.isArray(parts) || parts.length !== 4 || typeof parts[0] !== "string" || parts[0] !== row.refund_charge_id || parts[3] !== row.actor ||
          (parts[1] === null ? parts[2] !== null : !Number.isSafeInteger(parts[1]) || typeof parts[2] !== "string")) throw new Error("Invalid stored refund operation");
        await deps.payment.createRefund({ chargeId: parts[0], idempotencyKey: row.idempotency_key,
          ...(row.actor === null ? {} : { actor: row.actor }),
          ...(parts[1] === null ? {} : { amount: { amount: parts[1] as number, currency: parts[2] as string } }) });
      } else if (row.kind === "cancel") {
        const parts: unknown = JSON.parse(row.fingerprint);
        if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== row.object_id || parts[2] !== row.actor ||
          (parts[1] !== "now" && parts[1] !== "period_end")) throw new Error("Invalid stored cancellation operation");
        await deps.payment.cancelSubscription({ subscriptionId: row.object_id, when: parts[1], idempotencyKey: row.idempotency_key,
          ...(row.actor === null ? {} : { actor: row.actor }) });
      } else {
        if (!row.subject_kind || !row.subject_id || !row.reference_kind || !row.reference_id || !row.purchase_snapshot || !row.return_url || !row.cancel_url) throw new Error("Invalid stored checkout operation");
        const snapshot: unknown = JSON.parse(row.purchase_snapshot);
        if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !("kind" in snapshot)) throw new Error("Invalid stored checkout purchase");
        let purchase: import("./contracts.ts").CheckoutPurchase;
        if (snapshot.kind === "one_time" && "amount" in snapshot && "description" in snapshot && typeof snapshot.description === "string") {
          purchase = { kind: "one_time", amount: snapshot.amount as import("./contracts.ts").Money, description: snapshot.description,
            ...("lineItems" in snapshot ? { lineItems: snapshot.lineItems as readonly import("./contracts.ts").CheckoutLine[] } : {}) };
        } else if (snapshot.kind === "recurring" && "amount" in snapshot && "description" in snapshot && typeof snapshot.description === "string" && "interval" in snapshot && (snapshot.interval === "month" || snapshot.interval === "year")) {
          purchase = { kind: "recurring", amount: snapshot.amount as import("./contracts.ts").Money, description: snapshot.description, interval: snapshot.interval,
            ...("trialDays" in snapshot && typeof snapshot.trialDays === "number" ? { trialDays: snapshot.trialDays } : {}) };
        } else throw new Error("Invalid stored checkout purchase");
        await deps.payment.createCheckout({ driver: row.driver, subject: { kind: row.subject_kind, id: row.subject_id }, reference: { kind: row.reference_kind, id: row.reference_id },
          purchase, idempotencyKey: row.idempotency_key, returnUrl: row.return_url, cancelUrl: row.cancel_url });
      }
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .update({ error: "Payment operation reconciliation failed" })
        .run();
    }
  }
}

function rethrowWorkersLimit(error: unknown): void {
  if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
}
