import assert from "node:assert/strict";
import { createHash, createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { it } from "node:test";
import { verifyCreemWebhook, verifyPaddleWebhook } from "@service/common/payment/drivers/hmac-webhooks.ts";
import { verifyWaffoWebhook } from "@service/common/payment/drivers/waffo-signature.ts";
import { signZPayParameters, verifyZPayNotification } from "@service/common/payment/drivers/zpay-signature.ts";

it("verifies Creem signatures over exact body bytes", async () => {
  const body = new TextEncoder().encode('{ "id": "evt" }');
  const signature = createHmac("sha256", "secret").update(body).digest("hex");
  assert.equal((await verifyCreemWebhook({ body, signature, secret: "secret" })).id, "evt");
  await assert.rejects(() => verifyCreemWebhook({ body: new TextEncoder().encode('{"id":"evt"}'), signature, secret: "secret" }), /signature/);
});

it("verifies Paddle timestamps, rotation signatures, and raw bytes", async () => {
  const timestamp = "1700000000";
  const body = new TextEncoder().encode('{"event_id":"evt"}');
  const signature = createHmac("sha256", "secret").update(`${timestamp}:`).update(body).digest("hex");
  const input = { body, signature: `ts=${timestamp};h1=${"0".repeat(64)};h1=${signature}`, secret: "secret", now: 1700000000000 };
  assert.equal((await verifyPaddleWebhook(input)).event_id, "evt");
  await assert.rejects(() => verifyPaddleWebhook({ ...input, now: input.now + 6000 }), /timestamp/);
  await assert.rejects(() => verifyPaddleWebhook({ ...input, signature: `ts=${timestamp};ts=${timestamp};h1=${signature}` }), /timestamp/);
  await assert.rejects(() => verifyPaddleWebhook({ ...input, body: new TextEncoder().encode("{}") }), /signature/);
});

it("verifies Waffo's raw body, environment, store, retry window and unambiguous signature", () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const payload = JSON.stringify({ id: "f6c6bcaf-8ef3-4c72-98e5-68b5c0b6fc1a", eventId: "PAY_1234567890123456789012", eventType: "order.completed", storeId: "STO_1234567890123456789012", mode: "test", data: { orderId: "ORD_1234567890123456789012" } });
  const body = new TextEncoder().encode(payload);
  const sign = (timestamp: number) => `t=${timestamp},v1=${createSign("sha256").update(`${timestamp}.${payload}`).sign(keys.privateKey, "base64")}`;
  const verify = (signature: string, mode: "test" | "live" = "test", bytes = body) => verifyWaffoWebhook({ body: bytes, signature, mode, storeId: "STO_1234567890123456789012", publicKey: keys.publicKey });
  const timestamp = Date.now();
  assert.equal(verify(sign(timestamp)).eventType, "order.completed");
  assert.equal(verify(sign(timestamp - 44 * 60_000)).eventType, "order.completed");
  assert.throws(() => verify(sign(timestamp - 46 * 60_000)), /Invalid Waffo webhook/);
  assert.throws(() => verify(sign(timestamp), "live"), /Invalid Waffo webhook/);
  assert.throws(() => verify(`${sign(timestamp)},t=${timestamp}`), /Invalid Waffo webhook/);
  assert.throws(() => verify(sign(timestamp), "test", new TextEncoder().encode(`${payload} `)), /Invalid Waffo webhook/);
  const timestampEvent = JSON.stringify({ id: "ORD_1234567890123456789012", eventId: "ORD_1234567890123456789012-2026-04-10T08:31:00.000Z", eventType: "subscription.canceling", storeId: "STO_1234567890123456789012", mode: "test", data: {} });
  const eventSignature = createSign("sha256").update(`${timestamp}.${timestampEvent}`).sign(keys.privateKey, "base64");
  assert.equal(verifyWaffoWebhook({ body: new TextEncoder().encode(timestampEvent), signature: `t=${timestamp},v1=${eventSignature}`, mode: "test", storeId: "STO_1234567890123456789012", publicKey: keys.publicKey }).eventType, "subscription.canceling");
});

it("signs unescaped sorted values and rejects forged or ambiguous notifications", () => {
  const parameters = { pid: "123", out_trade_no: "order", trade_no: "trade", money: "1.00", type: "alipay", trade_status: "TRADE_SUCCESS", name: "\u5546\u54c1 & \u6807\u9898", param: "", sign_type: "MD5" };
  const canonical = "money=1.00&name=\u5546\u54c1 & \u6807\u9898&out_trade_no=order&pid=123&trade_no=trade&trade_status=TRADE_SUCCESS&type=alipay";
  const signature = createHash("md5").update(`${canonical}secret`).digest("hex");
  assert.equal(signZPayParameters(parameters, "secret"), signature);
  const query = new URLSearchParams({ ...parameters, sign: signature });
  assert.equal(verifyZPayNotification(query, "secret").trade_no, "trade");
  assert.throws(() => verifyZPayNotification(query, "wrong"), /Invalid ZPAY signature/);
  query.append("money", "100.00");
  assert.throws(() => verifyZPayNotification(query, "secret"), /Duplicate/);
});
