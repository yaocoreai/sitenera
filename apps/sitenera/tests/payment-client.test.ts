import assert from "node:assert/strict";
import { it } from "node:test";
import { PaymentClientError, openCheckout, readCheckout } from "@platform/theme/payment/client.ts";

it("uses owned checkout endpoints and only navigates to a validated HTTPS URL", async () => {
  const oldFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const redirects: string[] = [];
  const paths: string[] = [];
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { assign(value: string) { redirects.push(value); } } } });
    globalThis.fetch = async (url, options) => {
      paths.push(String(url));
      assert.equal(options?.credentials, "same-origin");
      if (paths.length === 1) return Response.json({ data: { id: "co1", status: "open", url: "https://checkout.stripe.com/pay/x" } });
      if (paths.length === 2) return Response.json({ data: { id: "co1", status: "completed", chargeStatus: "succeeded", subscriptionStatus: "trialing" } });
      if (paths.length === 3) return Response.json({ data: { id: "co1", status: "open", url: "javascript:alert(1)" } });
      if (paths.length === 4) return Response.json({ data: { id: "co1", status: "completed", chargeStatus: ["succeeded"] } });
      if (paths.length === 5) return Response.json({ data: { id: "co2", status: "open", clientAction: { sdk: "fake-sdk", data: { token: "client-token" } } } });
      return Response.json({ data: { id: "co2", status: "open", clientAction: { sdk: "https://unsafe.test/sdk.js", data: {} } } });
    };
    assert.equal((await openCheckout({ audience: "member", checkoutId: "co1" })).status, "open");
    assert.deepEqual(redirects, ["https://checkout.stripe.com/pay/x"]);
    const result = await readCheckout({ audience: "member", checkoutId: "co 1" });
    assert.deepEqual([result.status, result.chargeStatus, result.subscriptionStatus], ["completed", "succeeded", "trialing"]);
    assert.equal(paths[1], "/_/member/payment/checkout-status?checkoutId=co+1");
    await assert.rejects(() => openCheckout({ audience: "guest", checkoutId: "co1" }), (error: unknown) => error instanceof PaymentClientError && error.code === "payment_invalid_response");
    await assert.rejects(() => readCheckout({ audience: "member", checkoutId: "co1" }), (error: unknown) => error instanceof PaymentClientError && error.code === "payment_invalid_response");
    assert.deepEqual((await openCheckout({ audience: "guest", checkoutId: "co2" })).clientAction, { sdk: "fake-sdk", data: { token: "client-token" } });
    await assert.rejects(() => openCheckout({ audience: "guest", checkoutId: "co2" }), (error: unknown) => error instanceof PaymentClientError && error.code === "payment_invalid_response");
    assert.equal(redirects.length, 1);
  } finally {
    globalThis.fetch = oldFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});

it("reports network and response stream failures while opening an existing checkout", async () => {
  const oldFetch = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("connection closed");
      return new Response(new ReadableStream({ start(controller) { controller.error(new Error("response stream closed")); } }));
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(() => openCheckout({ audience: "guest", checkoutId: "co1" }),
        (error: unknown) => error instanceof PaymentClientError && error.code === "payment_network_error" && error.status === 0);
    }
  } finally { globalThis.fetch = oldFetch; }
});

it("opens a Paddle transaction with its public token and the original return URL", async () => {
  const oldFetch = globalThis.fetch, originalWindow = globalThis.window;
  const calls: unknown[] = [];
  const token = `test_${"t".repeat(27)}`, transactionId = `txn_${"b".repeat(26)}`;
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { Paddle: {
      Environment: { set: (environment: string) => calls.push(environment) }, Initialize: (input: unknown) => calls.push(input), Checkout: { open: (input: unknown) => calls.push(input) },
    } } });
    globalThis.fetch = async () => Response.json({ data: { id: "co", status: "open", clientAction: { sdk: "paddle", data: { mode: "test", clientToken: token, transactionId, successUrl: "https://shop.example/return?payment_checkout=co" } } } });
    await openCheckout({ audience: "member", checkoutId: "co" });
    assert.deepEqual(calls, ["sandbox", { token }, { transactionId, settings: { successUrl: "https://shop.example/return?payment_checkout=co" } }]);
  } finally {
    globalThis.fetch = oldFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
