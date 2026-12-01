import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { assertMoney, type Money } from "./contracts.ts";
import { paymentPublishEventJob } from "./events.ts";
import { dispatchPaymentJob } from "./dispatch.ts";

type CheckoutRow = Readonly<{
  id: string; amount: number; currency: string; subject_kind: string; subject_id: string;
  reference_kind: string; reference_id: string;
}>;
type ChargeRow = Readonly<{ id: string; checkout_id: string; amount: number; currency: string; status: string; version: number }>;

export async function recordChargeObservation(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  driver: string;
  account: string;
  mode: "test" | "live";
  checkoutId: string;
  providerChargeId: string;
  amount: Money;
  status: "succeeded" | "failed";
  verifiedSubscriptionId?: string;
  completeCheckout?: boolean;
}>): Promise<Readonly<{ id: string; changed: boolean }>> {
  assertMoney(input.amount);
  if (!input.driver || !input.account || !input.checkoutId || !input.providerChargeId ||
    !["succeeded", "failed"].includes(input.status)) throw new TypeError("Invalid payment charge observation");
  const db = deps.database;
  const queries = orm(db);
  const checkout = await queries
    .table("payment_checkout")
    .select(
      "id",
      "amount",
      "currency",
      "subject_kind",
      "subject_id",
      "reference_kind",
      "reference_id",
    )
    .where("id", input.checkoutId)
    .where("driver", input.driver)
    .where("account", input.account)
    .where("mode", input.mode)
    .first<CheckoutRow>();
  if (!checkout || checkout.currency !== input.amount.currency) {
    throw new Error("Payment charge does not match checkout");
  }
  if (input.verifiedSubscriptionId) {
    const queries = orm(db);
    const subscription = await queries
      .table("payment_subscription")
      .select("id")
      .where("driver", input.driver)
      .where("account", input.account)
      .where("mode", input.mode)
      .where("checkout_id", checkout.id)
      .where("provider_subscription_id", input.verifiedSubscriptionId)
      .first<{ id: string }>();
    if (!subscription) throw new Error("Payment charge does not match subscription");
  } else if (Number(checkout.amount) !== input.amount.amount) throw new Error("Payment charge does not match checkout");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const queries = orm(db);
    const existing = await queries
      .table("payment_charge")
      .select("id", "checkout_id", "amount", "currency", "status", "version")
      .where("driver", input.driver)
      .where("account", input.account)
      .where("mode", input.mode)
      .where("provider_charge_id", input.providerChargeId)
      .first<ChargeRow>();
    if (existing && (existing.checkout_id !== checkout.id || Number(existing.amount) !== input.amount.amount || existing.currency !== input.amount.currency)) {
      throw new Error("Payment charge conflicts with recorded facts");
    }
    if (existing?.status === input.status) {
      const queries = orm(db);
      if (input.completeCheckout && input.status === "succeeded") await queries
        .table("payment_checkout")
        .where("id", checkout.id)
        .where("driver", input.driver)
        .where("account", input.account)
        .where("mode", input.mode)
        .whereIn("status", ["creating", "open", "unknown", "expired"])
        .update({
          status: "completed",
          version: increment("version", 1),
          updated_at: new Date().toISOString(),
        })
        .run();
      return { id: existing.id, changed: false };
    }
    if (existing && existing.status !== "pending") throw new Error("Payment charge has conflicting terminal status");
    const chargeId = existing?.id ?? crypto.randomUUID();
    const version = existing ? Number(existing.version) + 1 : 1;
    const event = input.status === "succeeded" ? "payment.charge.succeeded" : "payment.charge.failed";
    const job = await deps.queue.prepare({ job: paymentPublishEventJob, payload: {
      event,
      data: {
        objectId: chargeId, version,
        subject: { kind: checkout.subject_kind, id: checkout.subject_id },
        reference: { kind: checkout.reference_kind, id: checkout.reference_id },
      },
    } });
    const now = new Date().toISOString();
    const transitionId = crypto.randomUUID();
    try {
      const queries = orm(db);
      const statements = existing ? [
        queries
          .table("payment_charge")
          .where("id", chargeId)
          .where("version", existing.version)
          .where("status", "pending")
          .update({ status: input.status, version, updated_at: now })
          .statement(),
        queries
          .table("payment_transition")
          .insertValues(
            ["id", "object_id", "version", "event_key", "publication_job_id", "created_at"],
            "(?,case when changes()>0 then ? else null end,?,?,?,?)",
            transitionId,
            chargeId,
            version,
            event,
            job.receipt.jobId,
            now,
          )
          .statement(),
      ] : [
        queries
          .table("payment_charge")
          .insert({
            id: chargeId,
            driver: input.driver,
            account: input.account,
            mode: input.mode,
            checkout_id: checkout.id,
            provider_charge_id: input.providerChargeId,
            amount: input.amount.amount,
            currency: input.amount.currency,
            refunded_amount: 0,
            status: input.status,
            version: 1,
            created_at: now,
            updated_at: now,
          })
          .statement(),
        queries
          .table("payment_transition")
          .insert({
            id: transitionId,
            object_id: chargeId,
            version,
            event_key: event,
            publication_job_id: job.receipt.jobId,
            created_at: now,
          })
          .statement(),
      ];
      const complete = input.completeCheckout && input.status === "succeeded" ? [queries
        .table("payment_checkout")
        .where("id", checkout.id)
        .where("driver", input.driver)
        .where("account", input.account)
        .where("mode", input.mode)
        .whereIn("status", ["creating", "open", "unknown", "expired"])
        .update({ status: "completed", version: increment("version", 1), updated_at: now })
        .statement()] : [];
      await db.batch([...complete, ...statements, ...job.statements]);
    } catch (error) {
      if ((isDatabaseConstraintError(error, "unique", "payment_charge") || isDatabaseConstraintError(error, "not_null", "payment_transition")) && attempt < 2) continue;
      throw error;
    }
    await dispatchPaymentJob(deps.queue, job);
    return { id: chargeId, changed: true };
  }
  throw new Error("Payment charge update conflicted repeatedly");
}
