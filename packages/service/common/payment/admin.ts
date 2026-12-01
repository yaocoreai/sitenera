import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { inspectEventByDedupe, inspectEventDeliveryIdentity, listFailedEventDeliveries, retryEventDelivery } from "../event/service.ts";
import { inspectQueueJob, listFailedQueueJobs, retryQueueJob } from "../queue/service.ts";
import type { RequestContext } from "../route/controller.ts";
import { defineValidator } from "../route/validator.ts";
import { PaymentUnsupportedError } from "./driver-capabilities.ts";
import { CancellationOutcomeUnknownError } from "./subscription.ts";
import { paymentEventNames } from "./events.ts";

const validator = defineValidator((s) => ({
  list: s.object({
    page: s.single(s.coerce.integer().min(1)).default(1),
    pageSize: s.single(s.coerce.integer().min(1).max(100)).default(20),
    status: s.single(s.string().trim().min(1).max(64)).optional(),
    mode: s.single(s.enum(["test", "live"] as const)).optional(),
    account: s.single(s.string().trim().min(1).max(255)).optional(),
    id: s.single(s.string().trim().min(1).max(255)).optional(),
  }),
  reconciliationList: s.object({
    page: s.single(s.coerce.integer().min(1)).default(1),
    pageSize: s.single(s.coerce.integer().min(1).max(100)).default(20),
    status: s.single(s.string().trim().min(1).max(64)).optional(),
    mode: s.single(s.enum(["test", "live"] as const)).optional(),
    account: s.single(s.string().trim().min(1).max(255)).optional(),
    id: s.single(s.string().trim().min(1).max(255)).optional(),
    reconciliation: s.single(s.enum(["needed", "clear"] as const)).optional(),
  }),
  notifications: s.object({ checkoutId: s.single(s.string().min(1).max(255)), page: s.single(s.coerce.integer().min(1)).default(1), deliveryId: s.single(s.string().min(1).max(255)).optional(), jobId: s.single(s.string().min(1).max(255)).optional() }),
  failedNotifications: s.object({ page: s.single(s.coerce.integer().min(1)).default(1) }),
  retryNotification: s.object({ checkoutId: s.string().min(1).max(255), deliveryId: s.string().min(1).max(255) }),
  retryPublication: s.object({ checkoutId: s.string().min(1).max(255), jobId: s.string().min(1).max(255) }),
  driverSettings: s.object({ driver: s.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/), values: s.json(), version: s.integer().min(0) }),
  driver: s.object({ driver: s.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/) }),
  cancel: s.object({
    subscriptionId: s.string().min(1).max(255),
    idempotencyKey: s.string().min(1).max(255),
    when: s.enum(["now", "period_end"] as const),
  }),
}));

export async function listPaymentCheckouts(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, reconciliation, ...filters } = ctx.parse(validator.reconciliationList, ctx.query, "query");
  return ctx.json(normalizeSafeIntegers(await paymentList(orm(await ctx.app.database()), "payment_checkout", filters, reconciliation).select("id", "driver", "account", "mode", "provider_checkout_id", "subject_kind", "subject_id", "reference_kind", "reference_id", "amount", "currency", "status", "reconcile_error", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize), ["amount"]));
}

async function paymentNotifications(ctx: RequestContext, checkoutId: string, page: number, deliveryId?: string, jobId?: string) {
  const database = await ctx.app.database();
  const db = orm(database);
  const checkout = await db
    .table("payment_checkout")
    .select("id")
    .where("id", checkoutId)
    .first<{ id: string }>();
  if (!checkout) ctx.fail(404, "payment_checkout_not_found", "Payment checkout is missing");
  const identity = deliveryId ? await inspectEventDeliveryIdentity(database, deliveryId) : null;
  const match = identity?.dedupe_key?.match(/^(.+):([1-9][0-9]*)$/);
  const version = match ? Number(match[2]) : 0;
  if (deliveryId && jobId) ctx.fail(400, "payment_invalid", "Invalid payment request");
  if (deliveryId && (!identity || !match || !Number.isSafeInteger(version))) ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  if (jobId && (await inspectQueueJob(database, jobId))?.key !== "payment.publish-event") ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  const scope = "(exists (select 1 from payment_charge c where c.id=t.object_id and c.checkout_id=?) or exists (select 1 from payment_subscription s where s.id=t.object_id and s.checkout_id=?) or exists (select 1 from payment_refund r join payment_charge c on c.id=r.charge_id where r.id=t.object_id and c.checkout_id=?))";
  const filter = deliveryId ? " and t.object_id=? and t.version=? and t.event_key=?" : jobId ? " and t.publication_job_id=?" : "";
  const values = deliveryId ? [match![1], version, identity!.event_key] : jobId ? [jobId] : [];
  const transitions = await db
    .table("payment_transition")
    .as("t")
    .selectRaw("t.object_id,t.version,t.event_key,t.publication_job_id,t.created_at")
    .whereRaw(scope + filter, checkoutId, checkoutId, checkoutId, ...values)
    .orderByRaw(deliveryId || jobId ? "" : "t.created_at desc,t.id desc")
    .limitRaw("?", deliveryId || jobId ? 1 : 21)
    .offsetRaw("?", deliveryId || jobId ? 0 : (page - 1) * 20)
    .getResult<{
      object_id: string;
      version: number;
      event_key: string;
      publication_job_id: string | null;
      created_at: string;
    }>();
  if ((deliveryId || jobId) && !transitions.results.length) ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  const items = await Promise.all(transitions.results.slice(0, 20).map(async (row) => ({ objectId: row.object_id, version: Number(row.version), eventKey: row.event_key, createdAt: row.created_at, event: await inspectEventByDedupe(database, row.event_key, `${row.object_id}:${row.version}`), publication: row.publication_job_id ? await inspectQueueJob(database, row.publication_job_id) : null })));
  return { items, page, hasNext: transitions.results.length > 20 };
}

export async function listPaymentNotifications(ctx: RequestContext) {
  requireAdmin(ctx);
  const { checkoutId, page, deliveryId, jobId } = ctx.parse(validator.notifications, ctx.query, "query");
  return ctx.json(await paymentNotifications(ctx, checkoutId, page, deliveryId, jobId));
}

export async function listFailedPaymentPublications(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page } = ctx.parse(validator.failedNotifications, ctx.query, "query");
  const database = await ctx.app.database();
  const failures = await listFailedQueueJobs(database, "payment.publish-event", page, 20);
  const items = await Promise.all(failures.items.map(async (item) => {
    const db = orm(database);
    const transition = await db
      .table("payment_transition")
      .as("t")
      .project(expr.col("t.event_key"), {
        expression: expr.coalesce(
          db
            .table("payment_charge")
            .project(expr.col("checkout_id"))
            .where(expr.eq(expr.col("id"), expr.col("t.object_id")))
            .scalar(),
          db
            .table("payment_subscription")
            .project(expr.col("checkout_id"))
            .where(expr.eq(expr.col("id"), expr.col("t.object_id")))
            .scalar(),
          db
            .table("payment_refund")
            .as("r")
            .project(expr.col("c.checkout_id"))
            .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
            .where(expr.eq(expr.col("r.id"), expr.col("t.object_id")))
            .scalar(),
        ),
        as: "checkout_id",
      })
      .where(expr.eq(expr.col("t.publication_job_id"), item.id))
      .first<{ event_key: string; checkout_id: string | null }>();
    return { id: item.id, status: item.status, updatedAt: item.updated_at, eventKey: transition?.event_key ?? null, checkoutId: transition?.checkout_id ?? null };
  }));
  return ctx.json({ items, page, hasNext: failures.hasNext, total: failures.total });
}

export async function listFailedPaymentNotifications(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page } = ctx.parse(validator.failedNotifications, ctx.query, "query");
  const database = await ctx.app.database();
  const failures = await listFailedEventDeliveries(database, paymentEventNames, page, 20);
  const items = await Promise.all(failures.items.map(async (item) => {
    const match = item.dedupe_key?.match(/^(.+):([1-9][0-9]*)$/);
    const version = match ? Number(match[2]) : 0;
    const db = orm(database);
    const checkout = match && Number.isSafeInteger(version) ? await db
      .table("payment_transition")
      .as("t")
      .project({
        expression: expr.coalesce(
          db
            .table("payment_charge")
            .project(expr.col("checkout_id"))
            .where(expr.eq(expr.col("id"), expr.col("t.object_id")))
            .scalar(),
          db
            .table("payment_subscription")
            .project(expr.col("checkout_id"))
            .where(expr.eq(expr.col("id"), expr.col("t.object_id")))
            .scalar(),
          db
            .table("payment_refund")
            .as("r")
            .project(expr.col("c.checkout_id"))
            .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
            .where(expr.eq(expr.col("r.id"), expr.col("t.object_id")))
            .scalar(),
        ),
        as: "checkout_id",
      })
      .where(
        expr.all(
          expr.eq(expr.col("t.object_id"), match[1]),
          expr.eq(expr.col("t.version"), version),
          expr.eq(expr.col("t.event_key"), item.event_key),
        ),
      )
      .first<{ checkout_id: string | null }>() : null;
    return { id: item.id, eventKey: item.event_key, subscriberKey: item.subscriber_key, status: item.status, updatedAt: item.updated_at, checkoutId: checkout?.checkout_id ?? null };
  }));
  return ctx.json({ items, page, hasNext: failures.hasNext, total: failures.total });
}

export async function retryPaymentNotification(ctx: RequestContext) {
  requireAdmin(ctx);
  const { checkoutId, deliveryId } = ctx.parse(validator.retryNotification, ctx.body, "body");
  const database = await ctx.app.database();
  const identity = await inspectEventDeliveryIdentity(database, deliveryId);
  const match = identity?.dedupe_key?.match(/^(.+):([1-9][0-9]*)$/);
  if (!identity || !match || !Number.isSafeInteger(Number(match[2]))) ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  const db = orm(database);
  const belongs = await db
    .table("payment_transition")
    .as("t")
    .project(expr.col("t.id"))
    .where(
      expr.all(
        expr.eq(expr.col("t.object_id"), match[1]),
        expr.eq(expr.col("t.version"), Number(match[2])),
        expr.eq(expr.col("t.event_key"), identity.event_key),
        expr.any(
          db
            .table("payment_charge")
            .as("c")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("c.id"), expr.col("t.object_id")),
                expr.eq(expr.col("c.checkout_id"), checkoutId),
              ),
            )
            .exists(),
          db
            .table("payment_subscription")
            .as("s")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("s.id"), expr.col("t.object_id")),
                expr.eq(expr.col("s.checkout_id"), checkoutId),
              ),
            )
            .exists(),
          db
            .table("payment_refund")
            .as("r")
            .project(expr.number(1))
            .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
            .where(
              expr.all(
                expr.eq(expr.col("r.id"), expr.col("t.object_id")),
                expr.eq(expr.col("c.checkout_id"), checkoutId),
              ),
            )
            .exists(),
        ),
      ),
    )
    .first<{ id: string }>();
  if (!belongs) ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  if (identity.status !== "dead_letter" && identity.status !== "unknown_outcome") ctx.fail(409, "payment_notification_not_retryable", "Payment notification cannot be retried");
  const result = await retryEventDelivery(ctx.app, deliveryId);
  if (!result.replayed) ctx.fail(409, "payment_notification_not_retryable", "Payment notification cannot be retried");
  return ctx.json(result);
}

export async function retryPaymentPublication(ctx: RequestContext) {
  requireAdmin(ctx);
  const { checkoutId, jobId } = ctx.parse(validator.retryPublication, ctx.body, "body");
  const database = await ctx.app.database();
  const db = orm(database);
  const belongs = await db
    .table("payment_transition")
    .as("t")
    .project(expr.col("t.id"))
    .where(
      expr.all(
        expr.eq(expr.col("t.publication_job_id"), jobId),
        expr.any(
          db
            .table("payment_charge")
            .as("c")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("c.id"), expr.col("t.object_id")),
                expr.eq(expr.col("c.checkout_id"), checkoutId),
              ),
            )
            .exists(),
          db
            .table("payment_subscription")
            .as("s")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("s.id"), expr.col("t.object_id")),
                expr.eq(expr.col("s.checkout_id"), checkoutId),
              ),
            )
            .exists(),
          db
            .table("payment_refund")
            .as("r")
            .project(expr.number(1))
            .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
            .where(
              expr.all(
                expr.eq(expr.col("r.id"), expr.col("t.object_id")),
                expr.eq(expr.col("c.checkout_id"), checkoutId),
              ),
            )
            .exists(),
        ),
      ),
    )
    .first<{ id: string }>();
  if (!belongs) ctx.fail(404, "payment_notification_not_found", "Payment notification not found");
  const result = await retryQueueJob(ctx.app, jobId, "payment.publish-event");
  if (!result.replayed) ctx.fail(409, "payment_notification_not_retryable", "Payment notification cannot be retried");
  return ctx.json(result);
}

export async function listPaymentSubscriptions(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, reconciliation, ...filters } = ctx.parse(validator.reconciliationList, ctx.query, "query");
  return ctx.json(await paymentList(orm(await ctx.app.database()), "payment_subscription", filters, reconciliation).select("id", "driver", "account", "mode", "checkout_id", "provider_subscription_id", "status", "cancel_at_period_end", "trial_end", "current_period_end", "reconcile_at", "reconcile_error", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize));
}

export async function listPaymentCharges(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, ...filters } = ctx.parse(validator.list, ctx.query, "query");
  return ctx.json(normalizeSafeIntegers(await paymentList(orm(await ctx.app.database()), "payment_charge", filters).select("id", "checkout_id", "driver", "account", "mode", "provider_charge_id", "amount", "currency", "refunded_amount", "refund_reserved", "status", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize), ["amount", "refunded_amount", "refund_reserved"]));
}

export async function listPaymentRefunds(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, ...filters } = ctx.parse(validator.list, ctx.query, "query");
  return ctx.json(normalizeSafeIntegers(await paymentList(orm(await ctx.app.database()), "payment_refund", filters).select("id", "charge_id", "driver", "account", "mode", "provider_refund_id", "amount", "currency", "status", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize), ["amount"]));
}

function paymentList(db: ReturnType<typeof orm>, table: string, filters: Readonly<Record<string, string | undefined>>, reconciliation?: "needed" | "clear") {
  let query = db.table(table);
  for (const [column, value] of Object.entries(filters)) {
    if (value) query = query.where(column, value);
  }
  if (reconciliation === "needed") return query.where("reconcile_error", "<>", "");
  if (reconciliation === "clear") return query.where(expr.any(expr.isNull(expr.col("reconcile_error")), expr.eq(expr.col("reconcile_error"), "")));
  return query;
}

function normalizeSafeIntegers<T extends Readonly<{ items: readonly Record<string, unknown>[] }>>(page: T, columns: readonly string[]) {
  return { ...page, items: page.items.map((item) => {
    const result = { ...item };
    for (const column of columns) {
      if (item[column] === null) continue;
      const value = Number(item[column]);
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid stored payment integer");
      result[column] = value;
    }
    return result;
  }) };
}

export async function listPaymentDrivers(ctx: RequestContext) {
  requireAdmin(ctx);
  return ctx.json(await (await ctx.app.payment()).describeDrivers());
}

export async function updatePaymentDriver(ctx: RequestContext) {
  const actor = requireAdmin(ctx);
  const input = ctx.parse(validator.driverSettings, ctx.body, "body");
  try { await (await ctx.app.payment()).updateDriverSettings({ ...input, actor }); return ctx.empty(204); }
  catch (error) { return failPayment(ctx, error); }
}

export async function testPaymentDriver(ctx: RequestContext) {
  requireAdmin(ctx);
  const input = ctx.parse(validator.driver, ctx.body, "body");
  try { return ctx.json(await (await ctx.app.payment()).testDriver(input)); }
  catch (error) { return failPayment(ctx, error); }
}

export async function listPaymentOperations(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, ...filters } = ctx.parse(validator.list, ctx.query, "query");
  return ctx.json(await paymentList(orm(await ctx.app.database()), "payment_operation", filters).select("id", "driver", "account", "mode", "kind", "object_id", "provider_idempotency_key", "retry_until", "status", "actor", "error", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize));
}

export async function listPaymentWebhooks(ctx: RequestContext) {
  requireAdmin(ctx);
  const { page, pageSize, ...filters } = ctx.parse(validator.list, ctx.query, "query");
  return ctx.json(await paymentList(orm(await ctx.app.database()), "payment_webhook", filters).select("id", "driver", "account", "mode", "provider_event_id", "event_type", "status", "error", "created_at", "updated_at").orderBy("created_at", "desc").orderBy("id", "desc").paginate(page, pageSize));
}

export async function cancelPaymentSubscription(ctx: RequestContext) {
  const actor = requireAdmin(ctx);
  const input = ctx.parse(validator.cancel, ctx.body, "body");
  try { return ctx.json(await (await ctx.app.payment()).cancelSubscription({ ...input, actor })); }
  catch (error) { return failPayment(ctx, error); }
}

function requireAdmin(ctx: RequestContext): string {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  return auth.accountId;
}

function failPayment(ctx: RequestContext, error: unknown): never {
  if (error instanceof PaymentUnsupportedError) ctx.fail(400, error.code, error.message);
  if (error instanceof CancellationOutcomeUnknownError) ctx.fail(503, "payment_outcome_unknown", "Payment operation outcome is unknown");
  if (error instanceof TypeError) ctx.fail(400, "payment_invalid", "Invalid payment request");
  if (error instanceof Error && error.message === "Config version is stale") ctx.fail(409, "payment_config_conflict", "Payment settings changed; reload and try again");
  if (error instanceof Error && ["Payment idempotency key conflict", "Payment API account mismatch", "Payment driver is not configured", "Payment source configuration changed"].includes(error.message)) {
    ctx.fail(409, "payment_conflict", error.message);
  }
  throw error;
}
