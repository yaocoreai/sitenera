import { s } from "@platform/schema/index.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { hostLookup, resolvedUpstreamBlocked } from "@platform/http/upstream.ts";
import { defineAITool } from "../contracts.ts";
import { AIError } from "../errors.ts";

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const bodyLimit = 100_000;
const timeoutMs = 15_000;

const blockedHeaders = new Set([
  "connection",
  "content-length",
  "host",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export type NetRequestInput = Readonly<{
  url: string;
  method?: (typeof methods)[number];
  headers?: readonly { name: string; value: string }[];
  body?: string;
}>;

export const netRequestTool = defineAITool({
  key: "common.net.request",
  description: "Request a known public HTTP(S) URL. Use GET to read text or HEAD for status only. Neither accepts a body. Use a modifying method only for a requested change. URLs with credentials and private network targets are rejected. Returns status, url, body and truncated. Check status before using the body as evidence. Redirects are not followed. Text is capped at 100000 characters and the timeout is 15 seconds.",
  input: s.object({
    url: s.string().trim().min(1).max(2_048),
    method: s.enum(methods).optional(),
    headers: s.array(s.object({
      name: s.string().trim().min(1).max(128),
      value: s.string().max(4_096),
    })).max(20).optional(),
    body: s.string().max(bodyLimit).optional(),
  }),
  create() {
    return (input, context) => {
      const request = input as NetRequestInput;
      if (context.context?.preview === true && request.method && request.method !== "GET" && request.method !== "HEAD") {
        throw new AIError("Preview requests can only read public resources");
      }
      return performNetRequest(request, context.signal);
    };
  },
});

export async function performNetRequest(
  input: NetRequestInput,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  lookup: (host: string) => Promise<readonly string[] | undefined> = (host) => hostLookup.addresses(host),
) {
  const url = requestUrl(input.url);
  if (await resolvedUpstreamBlocked(url, {
    skipDns: readServiceHost(undefined).deployment === "workers",
    lookup,
  })) {
    throw new AIError("AI request URL cannot target a private network");
  }
  const method = input.method ?? "GET";
  if ((method === "GET" || method === "HEAD") && input.body !== undefined) {
    throw new AIError(`AI request ${method} cannot include a body`);
  }
  const headers = new Headers();
  for (const header of input.headers ?? []) {
    if (blockedHeaders.has(header.name.toLowerCase())) {
      throw new AIError(`AI request header is not allowed: ${header.name}`);
    }
    try {
      headers.append(header.name, header.value);
    } catch (error) {
      throw new AIError(`AI request header cannot be sent: ${header.name}`, { cause: error });
    }
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(url, {
    method,
    headers,
    redirect: "manual",
    ...(input.body === undefined ? {} : { body: input.body }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "AI request failed";
    throw new AIError(message, { cause: error });
  });
  const raw = method === "HEAD" ? "" : await response.text();
  return {
    status: response.status,
    url,
    body: raw.length > bodyLimit ? raw.slice(0, bodyLimit) : raw,
    truncated: raw.length > bodyLimit,
  };
}

function requestUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AIError("AI request URL is invalid");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new AIError("AI request URL must be http or https");
  }
  if (url.username || url.password) {
    throw new AIError("AI request URL cannot include a username or password");
  }
  return url.toString();
}
