export class PayPalRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`PayPal request failed (${status})`);
    this.name = "PayPalRequestError";
    this.status = status;
  }
}

type PayPalClientOptions = Readonly<{
  clientId: string;
  clientSecret: string;
  mode: "test" | "live";
  fetch?: typeof fetch;
  timeoutMs?: number;
}>;

export function createPayPalClient(options: PayPalClientOptions) {
  const { clientId, clientSecret, mode } = options;
  if (!/^[\x21-\x7e]+$/.test(clientId) || clientId.includes(":") || !/^[\x21-\x7e]+$/.test(clientSecret) ||
    (mode !== "test" && mode !== "live")) throw new TypeError("Invalid PayPal credentials");
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new TypeError("Invalid PayPal timeout");
  const origin = mode === "test" ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
  const send = options.fetch ?? fetch;
  let cached: { value: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function fetchJson(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await send(`${origin}${path}`, { ...init, redirect: "error", signal: controller.signal });
      if (!response.ok) throw new PayPalRequestError(response.status);
      if (response.status === 204) return {};
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid PayPal response");
      return result as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }

  async function token(): Promise<string> {
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    if (!pending) {
      pending = (async () => {
        const response = await fetchJson("/v1/oauth2/token", {
          method: "POST",
          headers: { authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, "content-type": "application/x-www-form-urlencoded" },
          body: "grant_type=client_credentials",
        });
        if (typeof response.access_token !== "string" || !response.access_token || /[\r\n]/.test(response.access_token) ||
          typeof response.expires_in !== "number" || !Number.isFinite(response.expires_in) || response.expires_in <= 0) throw new Error("Invalid PayPal token response");
        cached = { value: response.access_token, expiresAt: Date.now() + Math.max(0, response.expires_in * 1000 - 60_000) };
        return response.access_token;
      })().finally(() => { pending = undefined; });
    }
    return pending;
  }

  return Object.freeze({
    async getAccount() {
      await token();
      return { id: clientId };
    },
    async request(input: Readonly<{ method: "GET" | "POST"; path: string; body?: Readonly<Record<string, unknown>>; idempotencyKey?: string; representation?: boolean }>) {
      if (!/^\/v[12]\/[A-Za-z0-9_/?=&%.:-]+$/.test(input.path) || input.path.includes("..")) throw new TypeError("Invalid PayPal API path");
      if (input.idempotencyKey !== undefined && (input.method !== "POST" || !/^[\x21-\x7e]{1,38}$/.test(input.idempotencyKey))) throw new TypeError("Invalid PayPal request ID");
      const headers = new Headers({ authorization: `Bearer ${await token()}`, accept: "application/json" });
      if (input.body) headers.set("content-type", "application/json");
      if (input.idempotencyKey) headers.set("paypal-request-id", input.idempotencyKey);
      if (input.representation) headers.set("prefer", "return=representation");
      return fetchJson(input.path, { method: input.method, headers, ...(input.body ? { body: JSON.stringify(input.body) } : {}) });
    },
  });
}
