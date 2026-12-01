import assert from "node:assert/strict";
import { createHash, createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { it } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

it("signs a Waffo request inside a Workers runtime", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const bundle = await build({ stdin: { contents: `
    import { createWaffoClient } from "@service/common/payment/drivers/waffo-client.ts";
    import { verifyWaffoWebhook } from "@service/common/payment/drivers/waffo-signature.ts";
    export default { async fetch(request) {
      const { privateKey, publicKey, payload, signature } = await request.json();
      verifyWaffoWebhook({ body: new TextEncoder().encode(payload), signature, mode: "test", storeId: "STO_1234567890123456789012", publicKey });
      const captured = [];
      const client = createWaffoClient({ accountId: "MER_1234567890123456789012", mode: "test", apiKey: privateKey, options: { storeId: "STO_1234567890123456789012" } }, { fetch: async (url, init) => {
        captured.push({ url: String(url), body: init.body, timestamp: init.headers["X-Timestamp"], signature: init.headers["X-Signature"] });
        return String(url).endsWith("/v1/graphql") ? Response.json({ data: { merchant: { id: "MER_1234567890123456789012", storeMerchants: [{ store: { id: "STO_1234567890123456789012" } }] } } }) : Response.json({ data: { ticket: { id: "TKT_1234567890123456789012" } } });
      } });
      await client.getAccount();
      await client.createRefundTicket({ paymentId: "PAY_1234567890123456789012", reason: "Refund", requestedAmount: { amount: "1.25", currency: "USD" }, refundTicketMerchantExternalId: "refund" }, "refund-key");
      return Response.json(captured);
    } };
  `, resolveDir: process.cwd(), sourcefile: "waffo-workers-test.ts", loader: "ts" }, bundle: true, write: false, format: "esm", platform: "browser", external: ["node:*", "crypto"], alias: { "@theme": "./packages/theme-lite", "@platform": "./packages/platform", "@service": "./packages/service", "@sitenera": "./apps/sitenera/src" } });
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, compatibilityDate: "2026-08-27", compatibilityFlags: ["nodejs_compat"], script: bundle.outputFiles[0]!.text }));
  try {
    const payload = JSON.stringify({ id: "PAY_1234567890123456789012", eventId: "PAY_1234567890123456789012", eventType: "order.completed", storeId: "STO_1234567890123456789012", mode: "test", data: {} });
    const timestamp = Date.now(), signature = `t=${timestamp},v1=${createSign("sha256").update(`${timestamp}.${payload}`).sign(keys.privateKey, "base64")}`;
    const response = await runtime.dispatchFetch("http://test.local/", { method: "POST", body: JSON.stringify({ privateKey: keys.privateKey, publicKey: keys.publicKey, payload, signature }) });
    assert.equal(response.status, 200);
    const results = await response.json() as Array<{ url: string; body: string; timestamp: string; signature: string }>;
    assert.deepEqual(results.map((result) => new URL(result.url).pathname), ["/v1/graphql", "/v1/actions/refund-ticket/create-ticket"]);
    for (const result of results) {
      const canonical = `POST\n${new URL(result.url).pathname}\n${result.timestamp}\n${createHash("sha256").update(result.body).digest("base64")}`;
      assert.equal(createVerify("sha256").update(canonical).verify(keys.publicKey, result.signature, "base64"), true);
    }
  } finally { await runtime.dispose(); }
});
