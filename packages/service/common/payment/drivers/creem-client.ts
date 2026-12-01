import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import type { PaymentSourceSettings } from "../registry.ts";

export function createCreemClient(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  if (!/^[\x21-\x7e]{1,512}$/.test(settings.apiKey) || (settings.mode !== "test" && settings.mode !== "live")) throw new TypeError("Invalid Creem configuration");
  const origin = settings.mode === "test" ? "https://test-api.creem.io" : "https://api.creem.io";
  const timeout = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new TypeError("Invalid Creem timeout");
  async function request(method: "GET" | "POST", path: string, body?: Readonly<Record<string, unknown>>, idempotencyKey?: string) {
    if (!/^\/v1\/[a-zA-Z0-9_/?=&%.:-]+$/.test(path) || path.includes("..") || (idempotencyKey !== undefined && !/^[\x21-\x7e]{1,255}$/.test(idempotencyKey))) throw new TypeError("Invalid Creem request");
    const headers = new Headers({ "x-api-key": settings.apiKey, accept: "application/json" });
    if (body) headers.set("content-type", "application/json");
    if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await (options.fetch ?? fetch)(`${origin}${path}`, { method, headers, redirect: "error", cache: "no-store", signal: controller.signal, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error("Creem request failed");
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Creem response");
      return value as Readonly<Record<string, unknown>>;
    } catch (error) {
      throw new Error(isWorkersPlatformLimitError(error) ? "Payment operation exceeded resource limits" : "Creem request failed");
    } finally { clearTimeout(timer); }
  }
  const id = (value: string) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TypeError("Invalid Creem identity");
    return encodeURIComponent(value);
  };
  return Object.freeze({
    async getAccount() {
      const webhookId = settings.options?.webhookId;
      if (typeof webhookId !== "string") throw new TypeError("Invalid Creem webhook ID");
      const webhook = await request("GET", `/v1/webhooks/${id(webhookId)}`);
      if (webhook.id !== webhookId || typeof webhook.store_id !== "string" || webhook.mode !== (settings.mode === "live" ? "prod" : "test")) throw new Error("Invalid Creem webhook response");
      return { id: webhook.store_id };
    },
    createProduct(body: Readonly<Record<string, unknown>>, key: string) { return request("POST", "/v1/products", body, key); },
    getProduct(productId: string) { return request("GET", `/v1/products/${id(productId)}`); },
    createCheckout(body: Readonly<Record<string, unknown>>) { return request("POST", "/v1/checkouts", body); },
    getCheckout(checkoutId: string) { return request("GET", `/v1/checkouts?checkout_id=${id(checkoutId)}`); },
    getTransaction(transactionId: string) { return request("GET", `/v1/transactions?transaction_id=${id(transactionId)}`); },
    listProductTransactions(productId: string, page: number) {
      if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw new TypeError("Invalid Creem transaction page");
      return request("GET", `/v1/transactions/search?product_id=${id(productId)}&page_number=${page}&page_size=50`);
    },
    refundTransaction(transactionId: string) { return request("POST", "/v1/refunds", { transaction_id: id(transactionId) }); },
    getSubscription(subscriptionId: string) { return request("GET", `/v1/subscriptions?subscription_id=${id(subscriptionId)}`); },
    cancelSubscription(subscriptionId: string, when: "now" | "period_end") { return request("POST", `/v1/subscriptions/${id(subscriptionId)}/cancel`, when === "now" ? { mode: "immediate" } : { mode: "scheduled", onExecute: "cancel" }); },
  });
}
