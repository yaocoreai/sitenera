import assert from "node:assert/strict";
import { it } from "node:test";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { eventTables } from "@service/common/event/tables.ts";
import { listFailedPaymentNotifications, listFailedPaymentPublications, listPaymentCheckouts, listPaymentSubscriptions } from "@service/common/payment/admin.ts";
import { paymentTables } from "@service/common/payment/tables.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import type { RequestContext } from "@service/common/route/controller.ts";

it("lists only failed payment deliveries and resolves their checkout across D1 pages", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "failed-payment-notifications", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const db = createWorkersD1Database(await mf.getD1Database("DB"));
    for (const statement of renderSqlSchema([...eventTables, ...queueTables, ...paymentTables]).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await db.prepare(statement).run();
    const at = "2026-01-01T00:00:00.000Z";
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct", "test", "member", "m", "order", "o", "{}", 100, "USD", "completed", 1, at, at).run();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,reconcile_error,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("needs-review", "waffo", "acct", "test", "member", "m", "order", "o2", "{}", 100, "USD", "open", "Waffo charged amount requires reconciliation", 1, at, at).run();
    function filterContext(reconciliation: "needed" | "clear") {
      return { state: { auth: { audience: "admin", accountId: "admin" } }, app: { async database() { return db; } }, query: {}, parse() { return { page: 1, pageSize: 1, reconciliation, mode: "test" }; }, json(data: unknown) { return data; } } as unknown as RequestContext;
    }
    type FilteredPage = { total: number; items: Array<{ id: string }> };
    const flagged = await listPaymentCheckouts(filterContext("needed")) as unknown as FilteredPage;
    assert.equal(flagged.total, 1);
    assert.equal(flagged.items[0]?.id, "needs-review");
    assert.equal((await listPaymentCheckouts(filterContext("clear")) as unknown as FilteredPage).total, 1);
    await db.prepare("update payment_checkout set reconcile_error=null where id='needs-review'").run();
    assert.equal((await listPaymentCheckouts(filterContext("needed")) as unknown as FilteredPage).total, 0);
    const cleared = await listPaymentCheckouts(filterContext("clear")) as unknown as FilteredPage;
    assert.equal(cleared.total, 2);
    assert.equal(cleared.items.length, 1);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,refund_reserved,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge", "stripe", "acct", "test", "checkout", "ch_test", 100, "USD", 0, 0, "succeeded", 1, at, at).run();
    for (let index = 1; index <= 22; index += 1) {
      const id = String(index).padStart(2, "0");
      await db.batch([
        db.prepare("insert into payment_transition (id,object_id,version,event_key,created_at) values (?,?,?,?,?)").bind(`transition${id}`, "charge", index, "payment.charge.succeeded", at),
        db.prepare("insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,created_at) values (?,?,2,'{}','[]','recorded',?,?,?)").bind(`event${id}`, "payment.charge.succeeded", `charge:${index}`, at, at),
        db.prepare("insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,4,4,?,?,?)").bind(`delivery${id}`, `event${id}`, "business", "default", index % 2 ? "dead_letter" : "unknown_outcome", at, at, at),
      ]);
    }
    await db.batch([
      db.prepare("insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,created_at) values (?,?,1,'{}','[]','recorded',?,?,?)").bind("other-event", "other.event", "other:1", at, at),
      db.prepare("insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,'dead_letter',4,4,?,?,?)").bind("other-delivery", "other-event", "business", "default", at, at, at),
    ]);
    function context(page: number) {
      return { state: { auth: { audience: "admin", accountId: "admin" } }, app: { async database() { return db; } }, query: {}, parse() { return { page }; }, json(data: unknown) { return data; } } as unknown as RequestContext;
    }
    type Page = { items: Array<{ id: string; checkoutId: string | null; status: string }>; hasNext: boolean; total: number };
    const first = await listFailedPaymentNotifications(context(1)) as unknown as Page;
    const second = await listFailedPaymentNotifications(context(2)) as unknown as Page;
    assert.equal(first.total, 22);
    assert.equal(second.total, 22);
    assert.equal(first.items.length, 20);
    assert.equal(first.hasNext, true);
    assert.equal(second.items.length, 2);
    assert.equal(second.hasNext, false);
    assert.ok([...first.items, ...second.items].every((item) => item.checkoutId === "checkout"));
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 22);
    await db.batch([
      db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)").bind("subscription", "stripe", "acct", "test", "checkout", "sub_test", "{}", "active", 0, 1, at, at),
      db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,provider_refund_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)").bind("refund", "stripe", "acct", "test", "charge", "re_test", 40, "USD", "succeeded", 1, at, at),
    ]);
    await db.prepare("update payment_subscription set reconcile_error='Subscription reconciliation failed' where id='subscription'").run();
    assert.equal((await listPaymentSubscriptions(filterContext("needed")) as unknown as FilteredPage).total, 1);
    await db.prepare("update payment_subscription set reconcile_error=null where id='subscription'").run();
    assert.equal((await listPaymentSubscriptions(filterContext("needed")) as unknown as FilteredPage).total, 0);
    const newer = "2026-01-02T00:00:00.000Z";
    for (const [objectId, eventKey] of [["subscription", "payment.subscription.updated"], ["refund", "payment.refund.updated"]] as const) {
      await db.batch([
        db.prepare("insert into payment_transition (id,object_id,version,event_key,created_at) values (?,?,1,?,?)").bind(`transition-${objectId}`, objectId, eventKey, newer),
        db.prepare("insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,created_at) values (?,?,2,'{}','[]','recorded',?,?,?)").bind(`event-${objectId}`, eventKey, `${objectId}:1`, newer, newer),
        db.prepare("insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,'dead_letter',4,4,?,?,?)").bind(`delivery-${objectId}`, `event-${objectId}`, "business", "default", newer, newer, newer),
      ]);
    }
    const related = await listFailedPaymentNotifications(context(1)) as unknown as Page;
    assert.equal(related.items.find((item) => item.id === "delivery-subscription")?.checkoutId, "checkout");
    assert.equal(related.items.find((item) => item.id === "delivery-refund")?.checkoutId, "checkout");
    await db.prepare("update event_deliveries set status='completed' where id=?").bind("delivery22").run();
    const after = await listFailedPaymentNotifications(context(1)) as unknown as Page;
    assert.ok(!after.items.some((item) => item.id === "delivery22"));
    for (let index = 1; index <= 22; index += 1) {
      const id = String(index).padStart(2, "0");
      await db.batch([
        db.prepare("insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,'{}',1,?,?,?,4,4,'idempotent',?,?,?)")
          .bind(`job${id}`, "default", "payment.publish-event", index % 2 ? "dead_letter" : "unknown_outcome", at, at, `trace${id}`, at, at),
        db.prepare("update payment_transition set publication_job_id=? where id=?").bind(`job${id}`, `transition${id}`),
      ]);
    }
    await db.prepare("insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,'{}',1,'dead_letter',?,?,4,4,'idempotent',?,?,?)")
      .bind("other-job", "default", "other.job", at, at, "trace-other", at, at).run();
    const firstPublications = await listFailedPaymentPublications(context(1)) as unknown as Page;
    const secondPublications = await listFailedPaymentPublications(context(2)) as unknown as Page;
    assert.equal(firstPublications.total, 22);
    assert.equal(secondPublications.total, 22);
    assert.equal(firstPublications.items.length, 20);
    assert.equal(firstPublications.hasNext, true);
    assert.equal(secondPublications.items.length, 2);
    assert.equal(secondPublications.hasNext, false);
    assert.ok([...firstPublications.items, ...secondPublications.items].every((item) => item.checkoutId === "checkout"));
    assert.equal(new Set([...firstPublications.items, ...secondPublications.items].map((item) => item.id)).size, 22);
    await db.prepare("update queue_job_records set status='completed' where id=?").bind("job22").run();
    const updatedPublications = await listFailedPaymentPublications(context(1)) as unknown as Page;
    assert.equal(updatedPublications.total, 21);
    assert.ok(!updatedPublications.items.some((item) => item.id === "job22"));
  } finally { await mf.dispose(); }
});
