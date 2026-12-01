import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../config/contracts.ts";
import { isDatabaseConstraintError } from "../../database/error.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import { PaymentWebhookRejected } from "../driver-capabilities.ts";
import { recordChargeObservation } from "../charge.ts";
import { dispatchPaymentJob } from "../dispatch.ts";
import { paymentProcessWebhookJob } from "../events.ts";
import { parseZPaySourceSettings } from "./zpay-config.ts";
import { createZPayDriver } from "./zpay.ts";
import { verifyZPayNotification } from "./zpay-signature.ts";

type Dependencies = Readonly<{ database: Database; config: Config; queue: Queue }>;

async function source(config: Config) {
  const record = await config.get("payment.driver.zpay");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  return parseZPaySourceSettings(record.value as Readonly<Record<string, unknown>>);
}

async function recordPaidOrder(deps: Dependencies, account: string, orderId: string, tradeNo: string, amount: number) {
  await recordChargeObservation(deps, { driver: "zpay", account, mode: "live", checkoutId: orderId, providerChargeId: tradeNo,
    amount: { amount, currency: "CNY" }, status: "succeeded", completeCheckout: true });
}

function amountInCents(value: unknown): number {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(value)) throw new Error("Invalid ZPAY amount");
  const [whole, fraction = ""] = value.split(".");
  const cents = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents < 1n || cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid ZPAY amount");
  return Number(cents);
}

export async function receiveZPayWebhook(deps: Dependencies, body: Uint8Array) {
  if (body.length > 64 * 1024) throw new PaymentWebhookRejected("Invalid ZPAY notification");
  const settings = await source(deps.config);
  let query: URLSearchParams;
  try { query = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
  catch { throw new PaymentWebhookRejected("Invalid ZPAY notification"); }
  const event = verifyZPayNotification(query, settings.apiKey);
  if (event.pid !== settings.accountId || (event.type !== "alipay" && event.type !== "wxpay") || event.trade_status !== "TRADE_SUCCESS" ||
    !/^[1-9]\d{0,31}$/.test(event.out_trade_no ?? "") || !/^[A-Za-z0-9_-]{1,128}$/.test(event.trade_no ?? "")) throw new PaymentWebhookRejected("Invalid ZPAY notification");
  let amount: number;
  try { amount = amountInCents(event.money); } catch { throw new PaymentWebhookRejected("Invalid ZPAY notification"); }
  const db = orm(deps.database);
  const checkout = await db
    .table("payment_checkout")
    .select("amount", "currency")
    .where("id", event.out_trade_no)
    .where("driver", "zpay")
    .where("account", settings.accountId)
    .where("mode", "live")
    .first<{ amount: number; currency: string }>();
  if (!checkout || checkout.currency !== "CNY" || Number(checkout.amount) !== amount) throw new PaymentWebhookRejected("Invalid ZPAY notification");
  const payload = JSON.stringify({ orderId: event.out_trade_no, tradeNo: event.trade_no, amount, channel: event.type });
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id", "payload")
    .where("driver", "zpay")
    .where("account", settings.accountId)
    .where("mode", "live")
    .where("provider_event_id", event.trade_no)
    .first<{ id: string; payload: string }>();
  const existing = await find();
  if (existing) {
    if (existing.payload !== payload) throw new PaymentWebhookRejected("Conflicting ZPAY notification");
    return { id: existing.id, duplicate: true };
  }
  const id = crypto.randomUUID();
  const job = await deps.queue.prepare({ job: paymentProcessWebhookJob, payload: { webhookId: id } });
  const now = new Date().toISOString();
  try {
    const db = orm(deps.database);
    await deps.database.batch([
      db
        .table("payment_webhook")
        .insert({
          id,
          driver: "zpay",
          account: settings.accountId,
          mode: "live",
          provider_event_id: event.trade_no,
          event_type: "TRADE_SUCCESS",
          status: "received",
          payload,
          created_at: now,
          updated_at: now,
        })
        .statement(),
      ...job.statements,
    ]);
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique", "payment_webhook")) throw error;
    const duplicate = await find();
    if (!duplicate) throw error;
    if (duplicate.payload !== payload) throw new PaymentWebhookRejected("Conflicting ZPAY notification");
    return { id: duplicate.id, duplicate: true };
  }
  await dispatchPaymentJob(deps.queue, job);
  return { id, duplicate: false };
}

export async function processZPayWebhook(deps: Dependencies, webhookId: string, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  const db = orm(deps.database);
  const row = await db
    .table("payment_webhook")
    .select("driver", "account", "mode", "status", "payload")
    .where("id", webhookId)
    .first<{ driver: string; account: string; mode: string; status: string; payload: string }>();
  if (!row || row.status === "processed") return;
  try {
    const settings = await source(deps.config);
    if (row.driver !== "zpay" || row.mode !== "live" || row.account !== settings.accountId) throw new Error("Payment source configuration changed");
    const event: unknown = JSON.parse(row.payload);
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("Invalid ZPAY event");
    const data = event as Record<string, unknown>;
    if (typeof data.orderId !== "string" || !/^[1-9]\d{0,31}$/.test(data.orderId) || typeof data.tradeNo !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(data.tradeNo) || !Number.isSafeInteger(data.amount) || Number(data.amount) < 1 || (data.channel !== "alipay" && data.channel !== "wxpay")) throw new Error("Invalid ZPAY event");
    const remote = await createZPayDriver(settings, options).getOrder(data.orderId);
    if (String(remote.pid) !== settings.accountId || String(remote.out_trade_no) !== data.orderId || String(remote.trade_no) !== data.tradeNo ||
      remote.type !== data.channel || Number(remote.status) !== 1 || amountInCents(remote.money) !== data.amount) throw new Error("ZPAY order does not match notification");
    await recordPaidOrder(deps, settings.accountId, data.orderId, data.tradeNo, Number(data.amount));
    const now = new Date().toISOString();
    const db = orm(deps.database);
    await db
      .table("payment_webhook")
      .where("id", webhookId)
      .where("status", "<>", "processed")
      .update({ status: "processed", error: null, updated_at: now })
      .run();
  } catch (error) {
    const db = orm(deps.database);
    await db
      .table("payment_webhook")
      .where("id", webhookId)
      .where("status", "<>", "processed")
      .update({
        status: "retry",
        error: "ZPAY order reconciliation failed",
        updated_at: new Date().toISOString(),
      })
      .run();
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : "ZPAY order reconciliation failed");
  }
}

export async function reconcileZPayOrders(deps: Dependencies, now: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
  const cutoff = new Date(now - 15 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_checkout")
    .select("id", "account", "amount", "currency", "updated_at")
    .where("driver", "zpay")
    .where("mode", "live")
    .where("status", "open")
    .where("updated_at", "<", cutoff)
    .orderBy("updated_at")
    .orderBy("id")
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      amount: number;
      currency: string;
      updated_at: string;
    }>();
  if (!rows.results.length) return;
  const settings = await source(deps.config);
  const driver = createZPayDriver(settings, options);
  let failed = false;
  for (const row of rows.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_checkout")
      .where("id", row.id)
      .where("status", "open")
      .where("updated_at", row.updated_at)
      .update({ updated_at: new Date(now).toISOString() })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.currency !== "CNY") throw new Error("Payment source configuration changed");
      const remote = await driver.getOrder(row.id);
      if (String(remote.pid) !== row.account || String(remote.out_trade_no) !== row.id || (remote.type !== "alipay" && remote.type !== "wxpay") || amountInCents(remote.money) !== Number(row.amount)) throw new Error("ZPAY order does not match checkout");
      if (Number(remote.status) === 0) continue;
      if (Number(remote.status) !== 1 || typeof remote.trade_no !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(remote.trade_no)) throw new Error("Invalid ZPAY order status");
      await recordPaidOrder(deps, row.account, row.id, remote.trade_no, Number(row.amount));
    } catch (error) {
      if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
      failed = true;
    }
  }
  if (failed) throw new Error("ZPAY order reconciliation failed");
}
