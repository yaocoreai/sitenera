import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import type { Payment, Subscription, SubscriptionStatus } from "./contracts.ts";
import { paymentPublishEventJob } from "./events.ts";
import { dispatchPaymentJob } from "./dispatch.ts";
import type { PaymentSourceSettings } from "./registry.ts";
import { capPaymentRetryDeadline, paymentRetryAllowed, paymentRetryDeadline } from "./retry-window.ts";

type SubscriptionRow = Readonly<{
  id: string; checkout_id: string; status: SubscriptionStatus; cancel_at_period_end: number;
  trial_end: string | null; current_period_end: string | null; version: number;
}>;
type CheckoutRow = Readonly<{
  id: string; purchase_snapshot: string;
  subject_kind: string; subject_id: string; reference_kind: string; reference_id: string;
}>;
type Dependencies = Readonly<{ database: Database; queue: Queue }>;
export type SubscriptionReader = Readonly<{
  getSubscription(id: string): Promise<Readonly<Record<string, unknown>>>;
  getTransaction?(id: string): Promise<Readonly<Record<string, unknown>>>;
  getCheckout?(id: string): Promise<Readonly<Record<string, unknown>>>;
  getProduct?(id: string): Promise<Readonly<Record<string, unknown>>>;
  getPlan?(id: string): Promise<Readonly<Record<string, unknown>>>;
  listCheckoutSessionsForSubscription?(id: string): Promise<Readonly<Record<string, unknown>>>;
}>;
export type SubscriptionDriver = SubscriptionReader & Readonly<{
  getAccount(): Promise<Readonly<Record<string, unknown>>>;
  cancelSubscription(input: { id: string; when: "now" | "period_end"; idempotencyKey: string }): Promise<Readonly<Record<string, unknown>>>;
}>;

export class SubscriptionChangedError extends Error {
  constructor() { super("Payment subscription changed during reconciliation"); this.name = "SubscriptionChangedError"; }
}

export class CancellationOutcomeUnknownError extends Error {
  constructor() { super("Subscription cancellation outcome is unknown"); this.name = "CancellationOutcomeUnknownError"; }
}

export function validateCancellationInput(input: Parameters<Payment["cancelSubscription"]>[0]): void {
  if (!input || typeof input.subscriptionId !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.subscriptionId) ||
    typeof input.idempotencyKey !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.idempotencyKey) ||
    (input.when !== "now" && input.when !== "period_end")) throw new TypeError("Invalid subscription cancellation");
  if (input.actor !== undefined && (typeof input.actor !== "string" || !/^[\x21-\x7e]{1,255}$/.test(input.actor))) throw new TypeError("Invalid cancellation actor");
}

export function createSubscriptionService(deps: Dependencies & Readonly<{
  config: Config;
  retryWindowMs(key: string): number;
  cancellationReplaySafety?(key: string): "idempotent" | "manual";
  parseSourceSettings(key: string, value: Readonly<Record<string, unknown>>): PaymentSourceSettings;
  resolveDriver(input: { key: string; settings: PaymentSourceSettings }): Promise<SubscriptionDriver>;
  reconcileSubscription(input: Readonly<{ driver: string; account: string; mode: "test" | "live"; providerSubscriptionId: string; reader: SubscriptionReader }>): Promise<Subscription>;
}>) {
  const db = deps.database;
  return Object.freeze({
    getSubscription: (id: string) => getSubscription(db, id),
    async cancelSubscription(input: Parameters<Payment["cancelSubscription"]>[0]): Promise<Subscription> {
      input = structuredClone(input);
      validateCancellationInput(input);
      const queries = orm(db);
      const source = await queries
        .table("payment_subscription")
        .select("driver", "account", "mode", "provider_subscription_id")
        .where("id", input.subscriptionId)
        .first<{ driver: string; account: string; mode: string; provider_subscription_id: string }>();
      if (!source || (source.mode !== "test" && source.mode !== "live")) throw new Error("Payment subscription is missing or unsupported");
      const record = await deps.config.get(`payment.driver.${source.driver}`);
      const value = record?.value;
      if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment driver is not configured");
      const settings = deps.parseSourceSettings(source.driver, value as Readonly<Record<string, unknown>>);
      if (settings.accountId !== source.account || settings.mode !== source.mode) throw new Error("Payment source configuration changed");
      const fingerprint = JSON.stringify([input.subscriptionId, input.when, input.actor ?? null]);
      const find = () => orm(db)
        .table("payment_operation")
        .select(
          "id",
          "object_id",
          "fingerprint",
          "provider_idempotency_key",
          "status",
          "retry_until",
          "created_at",
        )
        .where("kind", "cancel")
        .where("idempotency_key", input.idempotencyKey)
        .first<{
          id: string;
          object_id: string;
          fingerprint: string;
          provider_idempotency_key: string;
          status: string;
          retry_until: string | null;
          created_at: string;
        }>();
      let operation = await find();
      let driver: SubscriptionDriver | undefined;
      if (!operation) {
        driver = await deps.resolveDriver({ key: source.driver, settings });
        const operationId = crypto.randomUUID();
        const replaySafety = deps.cancellationReplaySafety?.(source.driver) ?? "idempotent";
        const key = `sitenera-${replaySafety === "manual" ? "manual-" : ""}cancel-${operationId}`;
        const now = new Date().toISOString();
        const retryUntil = replaySafety === "manual" ? null : paymentRetryDeadline(deps.retryWindowMs(source.driver), Date.parse(now));
        try {
          const queries = orm(db);
          await queries
            .table("payment_operation")
            .insert({
              id: operationId,
              driver: source.driver,
              account: source.account,
              mode: source.mode,
              kind: "cancel",
              idempotency_key: input.idempotencyKey,
              fingerprint,
              provider_idempotency_key: key,
              retry_until: retryUntil,
              object_id: input.subscriptionId,
              status: "pending",
              actor: input.actor ?? null,
              created_at: now,
              updated_at: now,
            })
            .run();
          operation = { id: operationId, object_id: input.subscriptionId, fingerprint, provider_idempotency_key: key, status: "pending", retry_until: retryUntil, created_at: now };
        } catch (error) {
          if (!isDatabaseConstraintError(error, "unique", "payment_operation")) throw error;
          operation = await find();
          if (!operation) throw error;
        }
      }
      if (operation.fingerprint !== fingerprint) throw new Error("Payment idempotency key conflict");
      const current = await getSubscription(db, input.subscriptionId);
      if (!current) throw new Error("Payment subscription is missing");
      if (operation.status === "succeeded") return current;
      driver ??= await deps.resolveDriver({ key: source.driver, settings });
      let providerCalled = false;
      try {
        if ((await driver.getAccount()).id !== source.account) throw new Error("Payment API account mismatch");
        const reconcile = () => deps.reconcileSubscription({ driver: source.driver, account: source.account, mode: source.mode as "test" | "live", providerSubscriptionId: source.provider_subscription_id, reader: driver });
        let state = await reconcile();
        if (!isCancellationSatisfied(state, input.when)) {
          const manual = operation.retry_until === null && operation.provider_idempotency_key.startsWith("sitenera-manual-cancel-");
          if (!manual && deps.cancellationReplaySafety?.(source.driver) === "manual") throw new CancellationOutcomeUnknownError();
          if (manual) {
            const queries = orm(db);
            const claimed = await queries
              .table("payment_operation")
              .where("id", operation.id)
              .where("status", "pending")
              .whereNull("retry_until")
              .update({
                status: "unknown",
                error: "Payment cancellation outcome could not be confirmed",
                updated_at: new Date().toISOString(),
              })
              .run();
            if (!claimed.rowsWritten) throw new CancellationOutcomeUnknownError();
          } else {
            const windowMs = deps.retryWindowMs(source.driver);
            const deadline = await capPaymentRetryDeadline(db, { operationId: operation.id, createdAt: operation.created_at, windowMs });
            if (!paymentRetryAllowed({ deadline, createdAt: operation.created_at, windowMs })) throw new CancellationOutcomeUnknownError();
          }
          providerCalled = true;
          await driver.cancelSubscription({ id: source.provider_subscription_id, when: input.when, idempotencyKey: operation.provider_idempotency_key });
          state = await reconcile();
        }
        if (!isCancellationSatisfied(state, input.when)) throw new CancellationOutcomeUnknownError();
        const queries = orm(db);
        await queries
          .table("payment_operation")
          .where("object_id", input.subscriptionId)
          .where("kind", "cancel")
          .where("idempotency_key", input.idempotencyKey)
          .whereIn("status", ["pending", "unknown"])
          .update({ status: "succeeded", error: null, updated_at: new Date().toISOString() })
          .run();
        return state;
      } catch (error) {
        const confirmed = await find();
        if (confirmed?.status === "succeeded") {
          const latest = await getSubscription(db, input.subscriptionId);
          if (latest && isCancellationSatisfied(latest, input.when)) return latest;
        }
        const retryablePresend = operation.retry_until === null && operation.provider_idempotency_key.startsWith("sitenera-manual-cancel-") && !providerCalled && !isWorkersPlatformLimitError(error);
        if (!retryablePresend) {
          const queries = orm(db);
          await queries
            .table("payment_operation")
            .where("object_id", input.subscriptionId)
            .where("kind", "cancel")
            .where("idempotency_key", input.idempotencyKey)
            .where("status", "pending")
            .update({ status: "unknown", updated_at: new Date().toISOString() })
            .run();
        }
        if (isWorkersPlatformLimitError(error)) throw new Error("Payment operation exceeded resource limits");
        if (retryablePresend) throw error;
        throw new CancellationOutcomeUnknownError();
      }
    },
  });
}

function isCancellationSatisfied(subscription: Subscription, when: "now" | "period_end") {
  return subscription.status === "canceled" || subscription.status === "ended" ||
    (when === "period_end" && subscription.cancelAtPeriodEnd);
}

export async function getSubscription(database: Database, id: string): Promise<Subscription | null> {
  const db = orm(database);
  const row = await db
    .table("payment_subscription")
    .select(
      "id",
      "checkout_id",
      "status",
      "cancel_at_period_end",
      "trial_end",
      "current_period_end",
      "version",
    )
    .where("id", id)
    .first<SubscriptionRow>();
  return row ? presentSubscription(row) : null;
}

export async function recordSubscriptionObservation(deps: Dependencies, input: Readonly<{
  driver: string; account: string; mode: "test" | "live"; providerSubscriptionId: string; checkoutId: string;
  expectedVersion: number; status: SubscriptionStatus; cancelAtPeriodEnd: boolean; trialEnd: string | null; currentPeriodEnd: string | null;
  completeCheckout?: boolean;
}>): Promise<Subscription> {
  if (![input.driver, input.account, input.providerSubscriptionId, input.checkoutId].every((value) => typeof value === "string" && /^[\x21-\x7e]{1,255}$/.test(value)) ||
    (input.mode !== "test" && input.mode !== "live") || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || input.expectedVersion >= Number.MAX_SAFE_INTEGER ||
    !["pending", "trialing", "active", "past_due", "paused", "canceled", "ended"].includes(input.status) || typeof input.cancelAtPeriodEnd !== "boolean" ||
    ![input.trialEnd, input.currentPeriodEnd].every(isPaymentTimestamp)) throw new TypeError("Invalid payment subscription observation");
  const db = deps.database;
  const queries = orm(db);
  const checkout = await queries
    .table("payment_checkout")
    .select(
      "id",
      "purchase_snapshot",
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
  if (!checkout) throw new Error("Payment subscription checkout mismatch");
  const snapshot: unknown = JSON.parse(checkout.purchase_snapshot);
  if (!snapshot || typeof snapshot !== "object" || !("kind" in snapshot) || snapshot.kind !== "recurring") throw new Error("Payment subscription purchase is invalid");
  const existing = await findSubscription(db, input.driver, input.account, input.mode, input.providerSubscriptionId);
  if ((existing ? Number(existing.version) : 0) !== input.expectedVersion) throw new SubscriptionChangedError();
  if (existing && existing.checkout_id !== checkout.id) throw new Error("Payment subscription checkout mismatch");
  const now = new Date().toISOString();
  const cancellations = existing ? await confirmedCancellations(db, existing.id, input.status, input.cancelAtPeriodEnd, now) : [];
  if (existing && existing.status === input.status && Boolean(existing.cancel_at_period_end) === input.cancelAtPeriodEnd &&
    existing.trial_end === input.trialEnd && existing.current_period_end === input.currentPeriodEnd) {
    const queries = orm(db);
    const complete = input.completeCheckout ? [queries
      .table("payment_checkout")
      .where("id", checkout.id)
      .whereIn("status", ["creating", "open", "unknown"])
      .update({ status: "completed", version: increment("version", 1), updated_at: now })
      .statement()] : [];
    if (cancellations.length || complete.length) await db.batch([...complete, ...cancellations]);
    return presentSubscription(existing);
  }
  const id = existing?.id ?? crypto.randomUUID();
  const version = input.expectedVersion + 1;
  const job = await deps.queue.prepare({ job: paymentPublishEventJob, payload: { event: "payment.subscription.updated", data: {
    objectId: id, version, subject: { kind: checkout.subject_kind, id: checkout.subject_id },
    reference: { kind: checkout.reference_kind, id: checkout.reference_id },
  } } });
  try {
    const queries = orm(db);
    const statements = existing ? [
      queries
        .table("payment_transition")
        .insertValues(
          ["id", "object_id", "version", "event_key", "publication_job_id", "created_at"],
          "(?,(select id from payment_subscription where id=? and version=?),?,'payment.subscription.updated',?,?)",
          crypto.randomUUID(),
          id,
          input.expectedVersion,
          version,
          job.receipt.jobId,
          now,
        )
        .statement(),
      queries
        .table("payment_subscription")
        .where("id", id)
        .where("version", input.expectedVersion)
        .update({
          status: input.status,
          cancel_at_period_end: input.cancelAtPeriodEnd ? 1 : 0,
          trial_end: input.trialEnd,
          current_period_end: input.currentPeriodEnd,
          version,
          updated_at: now,
        })
        .statement(),
    ] : [
      queries
        .table("payment_subscription")
        .insert({
          id,
          driver: input.driver,
          account: input.account,
          mode: input.mode,
          checkout_id: checkout.id,
          provider_subscription_id: input.providerSubscriptionId,
          purchase_snapshot: checkout.purchase_snapshot,
          status: input.status,
          cancel_at_period_end: input.cancelAtPeriodEnd ? 1 : 0,
          trial_end: input.trialEnd,
          current_period_end: input.currentPeriodEnd,
          version: 1,
          created_at: now,
          updated_at: now,
        })
        .statement(),
      queries
        .table("payment_transition")
        .insert({
          id: crypto.randomUUID(),
          object_id: id,
          version,
          event_key: "payment.subscription.updated",
          publication_job_id: job.receipt.jobId,
          created_at: now,
        })
        .statement(),
    ];
    const complete = input.completeCheckout ? [queries
      .table("payment_checkout")
      .where("id", checkout.id)
      .whereIn("status", ["creating", "open", "unknown"])
      .update({ status: "completed", version: increment("version", 1), updated_at: now })
      .statement()] : [];
    await db.batch([...complete, ...statements, ...cancellations, ...job.statements]);
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique", "payment_subscription") || isDatabaseConstraintError(error, "not_null", "payment_transition")) {
      throw new SubscriptionChangedError();
    }
    throw error;
  }
  await dispatchPaymentJob(deps.queue, job);
  const saved = await getSubscription(db, id);
  if (!saved) throw new Error("Payment subscription record is missing");
  return saved;
}

async function confirmedCancellations(db: Database, subscriptionId: string, status: SubscriptionStatus, periodEnd: boolean, now: string): Promise<DatabaseStatement[]> {
  const terminal = status === "canceled" || status === "ended";
  if (!terminal && !periodEnd) return [];
  const queries = orm(db);
  const pending = await queries
    .table("payment_operation")
    .select("id", "fingerprint", "actor")
    .where("object_id", subscriptionId)
    .where("kind", "cancel")
    .whereIn("status", ["pending", "unknown"])
    .getResult<{ id: string; fingerprint: string; actor: string | null }>();
  const result: DatabaseStatement[] = [];
  for (const operation of pending.results) {
    let fingerprint: unknown;
    try { fingerprint = JSON.parse(operation.fingerprint); } catch { continue; }
    if (!Array.isArray(fingerprint) || fingerprint.length !== 3 || fingerprint[0] !== subscriptionId || fingerprint[2] !== operation.actor ||
      (fingerprint[1] !== "now" && fingerprint[1] !== "period_end") || (!terminal && fingerprint[1] !== "period_end")) continue;
    const condition = fingerprint[1] === "now" ? "status in ('canceled','ended')" : "(status in ('canceled','ended') or cancel_at_period_end=1)";
    const queries = orm(db);
    result.push(queries
      .table("payment_operation")
      .updateRaw("status='succeeded',error=null,updated_at=?")
      .whereRaw(
        `id=? and object_id=? and kind='cancel' and fingerprint=? and status in ('pending','unknown') and exists (select 1 from payment_subscription where id=? and ${condition})`,
      )
      .statement(now, operation.id, subscriptionId, operation.fingerprint, subscriptionId));
  }
  return result;
}

function isPaymentTimestamp(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function findSubscription(database: Database, driver: string, account: string, mode: string, providerId: string) {
  const db = orm(database);
  return db
    .table("payment_subscription")
    .select(
      "id",
      "checkout_id",
      "status",
      "cancel_at_period_end",
      "trial_end",
      "current_period_end",
      "version",
    )
    .where("driver", driver)
    .where("account", account)
    .where("mode", mode)
    .where("provider_subscription_id", providerId)
    .first<SubscriptionRow>();
}

function presentSubscription(row: SubscriptionRow): Subscription {
  return { id: row.id, checkoutId: row.checkout_id, status: row.status, version: Number(row.version), cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    ...(row.trial_end ? { trialEnd: row.trial_end } : {}), ...(row.current_period_end ? { currentPeriodEnd: row.current_period_end } : {}) };
}

