import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import type { PaymentSourceSettings } from "../registry.ts";

export function createPaddleClient(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  if ((settings.mode !== "test" && settings.mode !== "live") || !/^[\x21-\x7e]{1,512}$/.test(settings.apiKey)) throw new TypeError("Invalid Paddle configuration");
  const origin = settings.mode === "test" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const timeout = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new TypeError("Invalid Paddle timeout");
  const id = (value: string, prefix: string) => {
    if (!new RegExp(`^${prefix}_[a-z0-9]{26}$`).test(value)) throw new TypeError("Invalid Paddle identity");
    return value;
  };
  async function requestEnvelope(method: "GET" | "POST", path: string, body?: Readonly<Record<string, unknown>>) {
    if (!/^\/[a-zA-Z0-9_/?=&%.:-]+$/.test(path) || path.includes("..")) throw new TypeError("Invalid Paddle request");
    const headers = new Headers({ authorization: `Bearer ${settings.apiKey}`, accept: "application/json" });
    if (body) headers.set("content-type", "application/json");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await (options.fetch ?? fetch)(`${origin}${path}`, { method, headers, redirect: "error", cache: "no-store", signal: controller.signal, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error("Paddle request failed");
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || Array.isArray(value) || !("data" in value)) throw new Error("Invalid Paddle response");
      return value as Readonly<Record<string, unknown>>;
    } catch (error) {
      throw new Error(isWorkersPlatformLimitError(error) ? "Payment operation exceeded resource limits" : "Paddle request failed");
    } finally { clearTimeout(timer); }
  }
  async function request(method: "GET" | "POST", path: string, body?: Readonly<Record<string, unknown>>) {
    const data = (await requestEnvelope(method, path, body)).data;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Paddle response");
    return data as Readonly<Record<string, unknown>>;
  }
  return Object.freeze({
    async getAccount() {
      const expected = id(settings.accountId, "ntfset");
      const setting = await request("GET", `/notification-settings/${expected}`);
      if (setting.id !== expected || setting.type !== "url") throw new Error("Invalid Paddle notification setting");
      return { id: expected };
    },
    createTransaction(body: Readonly<Record<string, unknown>>) { return request("POST", "/transactions", body); },
    getTransaction(transactionId: string) { return request("GET", `/transactions/${id(transactionId, "txn")}`); },
    async listSubscriptionTransactions(subscriptionId: string, after: string | null) {
      const subscription = id(subscriptionId, "sub");
      const cursor = after === null ? "" : `&after=${id(after, "txn")}`;
      const result = await requestEnvelope("GET", `/transactions?subscription_id=${subscription}&per_page=30${cursor}`);
      const meta = result.meta && typeof result.meta === "object" && !Array.isArray(result.meta) ? result.meta as Readonly<Record<string, unknown>> : {};
      const pagination = meta.pagination && typeof meta.pagination === "object" && !Array.isArray(meta.pagination) ? meta.pagination as Readonly<Record<string, unknown>> : {};
      if (!Array.isArray(result.data) || typeof pagination.has_more !== "boolean" || typeof pagination.next !== "string") throw new Error("Invalid Paddle transaction page");
      let next: URL;
      try { next = new URL(pagination.next); } catch { throw new Error("Invalid Paddle transaction page"); }
      const nextCursor = next.searchParams.get("after");
      if (next.origin !== origin || next.pathname !== "/transactions" || next.username || next.password || next.hash ||
        (pagination.has_more && (next.searchParams.getAll("after").length !== 1 || !nextCursor || !/^txn_[a-z0-9]{26}$/.test(nextCursor) || nextCursor === after))) throw new Error("Invalid Paddle transaction page");
      return { items: result.data as unknown[], next: pagination.has_more ? nextCursor : null };
    },
    getSubscription(subscriptionId: string) { return request("GET", `/subscriptions/${id(subscriptionId, "sub")}`); },
    cancelSubscription(subscriptionId: string, when: "now" | "period_end") { return request("POST", `/subscriptions/${id(subscriptionId, "sub")}/cancel`, { effective_from: when === "now" ? "immediately" : "next_billing_period" }); },
    createAdjustment(body: Readonly<Record<string, unknown>>) { return request("POST", "/adjustments", body); },
    getAdjustment(adjustmentId: string) { return request("GET", `/adjustments/${id(adjustmentId, "adj")}`); },
  });
}
