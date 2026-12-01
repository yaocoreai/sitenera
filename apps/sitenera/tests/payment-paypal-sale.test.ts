import assert from "node:assert/strict";
import { it } from "node:test";
import { createPayPalClient } from "@service/common/payment/drivers/paypal-client.ts";
import { refundPayPalSale, getPayPalSaleRefund, normalizePayPalSaleRefund } from "@service/common/payment/drivers/paypal-sale.ts";

it("refunds a subscription sale through the Sale API and verifies its identity and amount", async () => {
  const calls: Array<{ path: string; id: string | null; body: unknown }> = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    calls.push({ path, id: new Headers(init?.headers).get("paypal-request-id"), body: init?.body ? JSON.parse(String(init.body)) : null });
    return Response.json({ id: "REFUND1", state: "pending", sale_id: "SALE1", amount: { currency: "USD", total: "0.50" } });
  } });
  const expected = { saleId: "SALE1", amount: { amount: 50, currency: "USD" } };
  const refund = await refundPayPalSale(client, { ...expected, idempotencyKey: "operation" });
  assert.deepEqual(calls[0]?.body, { amount: { currency: "USD", total: "0.50" } });
  assert.equal(calls[0]?.path, "/v1/payments/sale/SALE1/refund");
  assert.ok(calls[0]?.id);
  assert.deepEqual(normalizePayPalSaleRefund(refund, expected), { id: "REFUND1", status: "pending" });
  assert.throws(() => normalizePayPalSaleRefund({ ...refund, sale_id: "OTHER" }, expected), /Invalid/);
  assert.throws(() => normalizePayPalSaleRefund({ ...refund, amount: { currency: "USD", total: "0.51" } }, expected), /Invalid/);
  await getPayPalSaleRefund(client, "REFUND1");
  assert.equal(calls[1]?.path, "/v1/payments/refund/REFUND1");
});
