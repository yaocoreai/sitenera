import assert from "node:assert/strict";
import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import { it } from "node:test";
import { TaxCategory } from "@waffo/pancake-ts";
import { createWaffoClient } from "@service/common/payment/drivers/waffo-client.ts";
import { parseWaffoCheckoutSettings } from "@service/common/payment/drivers/waffo-config.ts";

it("signs Waffo requests with the official SDK and scopes sessions to the configured merchant", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const settings = parseWaffoCheckoutSettings({ enabled: true, mode: "test", accountId: "MER_1234567890123456789012", apiKey: keys.privateKey, storeId: "STO_1234567890123456789012", taxCategory: "saas" });
  const requests: Array<{ path: string; key: string | null; body: Record<string, unknown> }> = [];
  const client = createWaffoClient(settings, { fetch: async (input, init) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers), body = String(init?.body);
    assert.equal(url.origin, "https://api.waffo.ai");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(headers.get("x-merchant-id"), "MER_1234567890123456789012");
    const canonical = `POST\n${url.pathname}\n${headers.get("x-timestamp")}\n${createHash("sha256").update(body).digest("base64")}`;
    assert.equal(createVerify("sha256").update(canonical).verify(keys.publicKey, headers.get("x-signature")!, "base64"), true);
    requests.push({ path: url.pathname, key: headers.get("x-idempotency-key"), body: JSON.parse(body) });
    if (url.pathname === "/v1/graphql") return Response.json({ data: { merchant: { id: "MER_1234567890123456789012", storeMerchants: [{ store: { id: "STO_1234567890123456789012" } }] } } });
    if (url.pathname === "/v1/actions/onetime-product/create-product") return Response.json({ data: { product: { id: "PROD_1234567890123456789012" } } });
    if (url.pathname === "/v1/actions/auth/issue-session-token") return Response.json({ data: { token: "customer_token", expiresAt: "2027-01-01T00:00:00Z" } });
    if (url.pathname === "/v1/actions/checkout/create-session") return Response.json({ data: { sessionId: "CHK_1234567890123456789012", checkoutUrl: "https://pay.waffo.ai/store/demo/checkout/CHK_1234567890123456789012", expiresAt: "2027-01-01T00:00:00Z" } });
    throw new Error("Unexpected request");
  } });
  assert.deepEqual(await client.getAccount(), { id: "MER_1234567890123456789012" });
  assert.equal((await client.createOneTimeProduct({ storeId: "STO_1234567890123456789012", name: "Product", prices: { USD: { amount: "1.25", taxCategory: TaxCategory.SaaS } } }, "product-1")).product.id, "PROD_1234567890123456789012");
  const checkout = await client.createCheckout({ productId: "PROD_1234567890123456789012", currency: "USD", orderMerchantExternalId: "local" }, "checkout-1");
  assert.equal(checkout.sessionId, "CHK_1234567890123456789012");
  assert.equal((await client.issueToken("PROD_1234567890123456789012", "member-hash")).token, "customer_token");
  assert.equal(requests.find((request) => request.path === "/v1/actions/checkout/create-session")?.key, "checkout-1");
  assert.equal(requests.find((request) => request.path === "/v1/actions/auth/issue-session-token")?.key, null);
});

it("rejects a different store and hides provider errors containing credentials", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const settings = parseWaffoCheckoutSettings({ enabled: true, mode: "live", accountId: "MER_1234567890123456789012", apiKey: keys.privateKey, storeId: "STO_1234567890123456789012", taxCategory: "saas" });
  const mismatch = createWaffoClient(settings, { fetch: async () => Response.json({ data: { merchant: { id: "MER_1234567890123456789012", storeMerchants: [{ store: { id: "STO_2222222222222222222222" } }] } } }) });
  await assert.rejects(() => mismatch.getAccount(), /Invalid Waffo merchant or store/);
  const failing = createWaffoClient(settings, { fetch: async () => { throw new Error("secret and merchant details"); } });
  await assert.rejects(() => failing.getAccount(), (error: unknown) => error instanceof Error && error.message === "Waffo request failed");
});
