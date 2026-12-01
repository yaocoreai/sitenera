import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { paymentTables } from "@service/common/payment/tables.ts";
import { listPaymentCheckouts } from "@service/common/payment/admin.ts";
import { readPaymentStatistics } from "@service/common/payment/statistics.ts";
import type { RequestContext } from "@service/common/route/controller.ts";

for (const backend of ["sqlite", "d1"]) it(`aggregates complete payment facts without mixing environments or currencies (${backend})`, async () => {
  const directory = await mkdtemp(join(tmpdir(), "payment-statistics-"));
  const sqlite = backend === "sqlite" ? createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor()) : undefined;
  const mf = backend === "d1" ? new Miniflare({ workers: [{ config: { name: "payment-statistics", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] }) : undefined;
  try {
    const db = sqlite ?? createWorkersD1Database(await mf!.getD1Database("DB"));
    for (const sql of renderSqlSchema(paymentTables).split(/;\s*(?:\n|$)/).map((sql) => sql.trim()).filter(Boolean)) await db.prepare(sql).run();
    const now = new Date().toISOString();
    for (const [id, mode, currency, amount, status] of [["usd", "live", "USD", 1000, "succeeded"], ["eur", "live", "EUR", 2000, "succeeded"], ["test", "test", "USD", 9000, "succeeded"], ["failed", "live", "USD", 500, "failed"]] as const) {
      await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,'stripe','acct',?,'member','m','order',?,'{}',?,?,'completed',1,?,?)").bind(id, mode, id, amount, currency, now, now).run();
      await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,refund_reserved,status,version,created_at,updated_at) values (?,'stripe','acct',?,?,?,?,?,0,0,?,1,?,?)").bind(id, mode, id, `provider_${id}`, amount, currency, status, now, now).run();
    }
    await db.prepare("update payment_charge set refunded_amount=200,refund_reserved=100 where id='usd'").run();
    await db.prepare("update payment_checkout set reconcile_error='Review' where id='eur'").run();
    const call = (input: Record<string, unknown>, admin = true) => readPaymentStatistics({ state: { auth: admin ? { audience: "admin" } : undefined }, query: input, parse() { return input; }, app: { async database() { return db; } }, json(value: unknown) { return value; }, fail(_status: number, _code: string, message: string) { throw new Error(message); } } as unknown as RequestContext) as unknown as Promise<any>;
    await assert.rejects(() => call({}, false), /Authentication/);
    await assert.rejects(() => call({ account: "acct" }), /require/);
    const live = await call({ mode: "live" });
    assert.equal(live.money.length, 2);
    assert.deepEqual(live.money.find((row: any) => row.currency === "USD"), { mode: "live", currency: "USD", count: 1, received: 1000, refunded: 200, reserved: 100 });
    assert.equal(live.groups.charges.find((row: any) => row.status === "succeeded").count, 2);
    assert.equal(live.trend.reduce((sum: number, row: any) => sum + row.count, 0), 2);
    assert.equal(live.providers[0].count, 2);
    const test = await call({ mode: "test" });
    assert.equal(test.money[0].received, 9000);
    const filtered = await call({ kind: "charges", id: "usd", mode: "live", status: "succeeded" });
    assert.deepEqual(filtered.groups.charges, [{ status: "succeeded", count: 1, review: 0 }]);
    const review = await call({ kind: "checkouts", mode: "live", reconciliation: "needed" });
    assert.deepEqual(review.groups.checkouts, [{ status: "completed", count: 1, review: 1 }]);
    await assert.rejects(() => call({ kind: "charges", reconciliation: "needed" }), /require checkouts or subscriptions/);
    await db.prepare("update payment_checkout set reconcile_error='' where id='usd'").run();
    const clearFilters = { mode: "live", reconciliation: "clear" };
    const clear = await call({ kind: "checkouts", ...clearFilters });
    const list = await listPaymentCheckouts({
      state: { auth: { audience: "admin", accountId: "administrator" } }, query: clearFilters,
      parse() { return { ...clearFilters, page: 1, pageSize: 20 }; },
      app: { async database() { return db; } }, json(value: unknown) { return value; },
    } as unknown as RequestContext) as unknown as { total: number; items: { id: string }[] };
    assert.equal(clear.groups.checkouts[0].count, list.total);
    assert.ok(list.items.some(row => row.id === "usd"));
    const missing = await call({ kind: "refunds" });
    assert.deepEqual(missing.groups.refunds, []);
    const start = `${live.from}T00:00:00.000Z`;
    const end = new Date(Date.parse(`${live.to}T00:00:00.000Z`) + 86400000).toISOString();
    await db.prepare("update payment_charge set created_at=? where id='usd'").bind(start).run();
    await db.prepare("update payment_charge set created_at=? where id='eur'").bind(end).run();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,amount,currency,status,version,created_at,updated_at) values ('refund','stripe','acct','live','usd',200,'USD','succeeded',1,?,?)").bind(start, start).run();
    const boundary = await call({ mode: "live" });
    assert.deepEqual(boundary.trend.sort((a: any, b: any) => a.kind.localeCompare(b.kind)), [
      { kind: "charges", day: live.from, count: 1 },
      { kind: "refunds", day: live.from, count: 1 },
    ]);
    assert.equal(boundary.money.find((row: any) => row.currency === "EUR").received, 2000, "all-time funds are independent of the trend window");
    await db.prepare("update payment_charge set created_at=? where id='usd'").bind(new Date(Date.parse(start) - 1).toISOString()).run();
    const outside = await call({ mode: "live" });
    assert.deepEqual(outside.trend, [{ kind: "refunds", day: live.from, count: 1 }]);
    await db.prepare("update payment_charge set amount=?,refunded_amount=0,refund_reserved=0 where id='usd'").bind(Number.MAX_SAFE_INTEGER).run();
    const exact = await call({ mode: "live" });
    assert.equal(exact.money.find((row: any) => row.currency === "USD").received, Number.MAX_SAFE_INTEGER);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values ('extra','stripe','acct','live','usd','provider_extra',1,'USD',0,'succeeded',1,?,?)").bind(now, now).run();
    const unsafe = await call({ mode: "live" });
    assert.equal(unsafe.money.find((row: any) => row.currency === "USD").received, null, "unsafe monetary totals must not be rounded for display");
    await db.prepare(`with recursive n(i) as (select 1 union all select i+1 from n where i<1025)
      insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at)
      select 'large_' || i,'stripe','acct','live','usd','provider_large_' || i,?,'USD',0,'succeeded',1,?,? from n`)
      .bind(Number.MAX_SAFE_INTEGER, now, now).run();
    const overflow = await call({ mode: "live" });
    assert.equal(overflow.money.find((row: any) => row.currency === "USD").received, null);
    assert.equal(overflow.money.find((row: any) => row.currency === "EUR").received, 2000);

  } finally { sqlite?.close(); await mf?.dispose(); await rm(directory, { recursive: true, force: true }); }
});
