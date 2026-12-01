import { WaffoPancake, type CreateOnetimeProductParams, type CreateSubscriptionProductParams, type CreateCheckoutSessionParams, type CreateRefundTicketParams } from "@waffo/pancake-ts";
import { createHash, createPrivateKey, createSign } from "node:crypto";
import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import type { PaymentSourceSettings } from "../registry.ts";

export function createWaffoClient(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  if ((settings.mode !== "test" && settings.mode !== "live") || !/^MER_[A-Za-z0-9]{22}$/.test(settings.accountId)) throw new TypeError("Invalid Waffo configuration");
  const timeout = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new TypeError("Invalid Waffo timeout");
  const safeFetch: typeof fetch = async (request, init) => {
    const url = new URL(typeof request === "string" ? request : request instanceof URL ? request.toString() : request.url);
    if (url.origin !== "https://api.waffo.ai" || url.username || url.password || url.hash) throw new Error("Invalid Waffo request");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await (options.fetch ?? fetch)(url.toString(), { ...init, redirect: "error", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Waffo request failed");
      return response;
    } finally { clearTimeout(timer); }
  };
  let client: WaffoPancake;
  try { client = new WaffoPancake({ merchantId: settings.accountId, privateKey: settings.apiKey, environment: settings.mode === "test" ? "test" : "prod", fetch: safeFetch }); }
  catch { throw new TypeError("Invalid Waffo configuration"); }
  async function run<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (error) { throw new Error(isWorkersPlatformLimitError(error) ? "Payment operation exceeded resource limits" : "Waffo request failed"); }
  }
  return Object.freeze({
    async getAccount() {
      const result = await run(() => client.graphql.query<{ merchant: { id: string; storeMerchants: Array<{ store: { id: string } }> } }>({
        query: "query ($id: String!) { merchant(id: $id) { id storeMerchants { store { id } } } }", variables: { id: settings.accountId },
      }));
      if (result.errors?.length || result.data?.merchant?.id !== settings.accountId || !Array.isArray(result.data.merchant.storeMerchants) ||
        !result.data.merchant.storeMerchants.some((entry) => entry?.store?.id === settings.options?.storeId)) throw new Error("Invalid Waffo merchant or store");
      return { id: settings.accountId };
    },
    createOneTimeProduct: (input: CreateOnetimeProductParams, idempotencyKey: string) => run(() => client.onetimeProducts.create(input, { idempotencyKey })),
    createSubscriptionProduct: (input: CreateSubscriptionProductParams, idempotencyKey: string) => run(() => client.subscriptionProducts.create(input, { idempotencyKey })),
    publishOneTimeProduct: (id: string, idempotencyKey: string) => run(() => client.onetimeProducts.publish({ id }, { idempotencyKey })),
    publishSubscriptionProduct: (id: string, idempotencyKey: string) => run(() => client.subscriptionProducts.publish({ id }, { idempotencyKey })),
    createCheckout: (input: CreateCheckoutSessionParams, idempotencyKey: string) => run(() => client.checkout.createSession(input, { idempotencyKey })),
    issueToken: (productId: string, buyerIdentity: string) => run(() => client.auth.issueSessionToken({ productId, buyerIdentity })),
    cancelSubscription: (id: string, idempotencyKey: string) => run(() => client.orders.cancelSubscription({ orderId: id }, { idempotencyKey })),
    async createRefundTicket(input: CreateRefundTicketParams, idempotencyKey: string) {
      return run(async () => {
        const path = "/v1/actions/refund-ticket/create-ticket", body = JSON.stringify(input), timestamp = String(Math.floor(Date.now() / 1000));
        const digest = createHash("sha256").update(body).digest("base64"), canonical = `POST\n${path}\n${timestamp}\n${digest}`;
        const raw = settings.apiKey.replace(/\\n/g, "\n").trim();
        const pem = raw.includes("-----BEGIN") ? raw : `-----BEGIN PRIVATE KEY-----\n${raw.replace(/\s/g, "")}\n-----END PRIVATE KEY-----`;
        const signature = createSign("sha256").update(canonical).sign(createPrivateKey(pem), "base64");
        const response = await safeFetch(`https://api.waffo.ai${path}`, { method: "POST", headers: { "content-type": "application/json", "X-Merchant-Id": settings.accountId,
          "X-Timestamp": timestamp, "X-Signature": signature, "X-Idempotency-Key": idempotencyKey }, body });
        const envelope: unknown = await response.json();
        if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw new Error("Invalid Waffo response");
        const value = envelope as Record<string, unknown>;
        if (value.errors !== undefined && (!Array.isArray(value.errors) || value.errors.length)) throw new Error("Waffo request failed");
        if (!value.data || typeof value.data !== "object" || Array.isArray(value.data)) throw new Error("Invalid Waffo response");
        return value.data as Readonly<Record<string, unknown>>;
      });
    },
    async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
      const result = await run(() => client.graphql.query<T>({ query, variables }));
      if (result.errors?.length || !result.data) throw new Error("Invalid Waffo query response");
      return result.data;
    },
  });
}
