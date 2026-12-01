import { ServiceFailure } from "@platform/http/failure.ts";
import { s, type JsonValue } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { authAccessCookieName, authRefreshCookieName } from "../../../common/auth/policy.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import type { RouteSpecification } from "../../../common/route/definition.ts";
import { adminAssistantAgent } from "./agent.ts";
import contracts from "./api-contracts.json" with { type: "json" };
import { assistantReadOperations } from "./api-operations.ts";
import { assistantGuideSlug } from "./guides.ts";

type ObjectContract = {
  properties?: Readonly<Record<string, unknown>>;
};
type Operation = {
  id: string;
  method: string;
  path: string;
  query?: ObjectContract;
  body?: ObjectContract;
};

const operations = new Map(Object.entries(contracts as Record<string, Operation>)
  .filter(([specification]) => Object.hasOwn(assistantReadOperations, specification))
  .map(([specification, operation]) => [operation.id, {
    specification: specification as RouteSpecification,
    slug: assistantReadOperations[specification]!,
    operation,
  }]));

export function createAdminAssistantApiCaller(ctx: RequestContext, signal: AbortSignal): RequestContext["callRoute"] {
  const callRoute = ctx.callRoute;
  const principal = ctx.state.auth;
  if (!callRoute || principal?.audience !== "admin") return undefined;
  const { audience, accountId, sessionId } = principal;
  const expectedPrincipal = { audience, accountId, sessionId };

  const bearer = /^Bearer\s+(\S+)$/i.exec(ctx.headers.get("authorization")?.trim() ?? "")?.[1];
  if (bearer?.startsWith("agt-")) return undefined;
  const headers = new Headers();
  if (bearer) {
    headers.set("authorization", `Bearer ${bearer}`);
  } else {
    const names = [
      authAccessCookieName(ctx.app.platform.appName, "admin"),
      authRefreshCookieName(ctx.app.platform.appName, "admin"),
    ];
    const cookies = names.flatMap((name) => {
      const value = ctx.cookie.get(name);
      return value ? [`${name}=${encodeURIComponent(value)}`] : [];
    });
    if (!cookies.length) return undefined;
    headers.set("cookie", cookies.join("; "));
  }
  return async (specification, options) => {
    if (!Object.hasOwn(assistantReadOperations, specification)) {
      throw new ServiceFailure({ status: 403, code: "operation_not_registered", message: "Operation is not registered" });
    }
    const callHeaders = new Headers(headers);
    if (options?.body !== undefined) callHeaders.set("content-type", "application/json");
    return callRoute(specification, {
      query: options?.query,
      body: options?.body,
      headers: callHeaders,
      expectedPrincipal,
      signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
    });
  };
}

export const adminAssistantApiDescribe = defineAITool({
  key: "admin.assistant.api.describe",
  description: "List executable read-only Admin API operations and their JSON schemas. Pass a feature guide slug to filter, or omit it to discover supported operations. Use the returned id, query and body schemas with admin_assistant_api_call.",
  input: s.object({ slug: s.string().min(1).max(128).pattern(assistantGuideSlug).optional() }),
  create() {
    return async (input, { agent, callRoute }) => {
      if (agent !== adminAssistantAgent || !callRoute) return { status: "unavailable" };
      const { slug } = input as { slug?: string };
      return {
        status: "ok",
        operations: [...operations.values()].filter((entry) => !slug || entry.slug === slug)
          .map((entry) => ({ slug: entry.slug, ...entry.operation })),
      };
    };
  },
});

type QueryScalar = string | number | boolean;
function isQueryScalar(value: JsonValue): value is QueryScalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isQueryValue(value: JsonValue): value is QueryScalar | QueryScalar[] {
  return Array.isArray(value) ? value.every(isQueryScalar) : isQueryScalar(value);
}

type ApiInput = {
  operationId: string;
  query?: Record<string, JsonValue>;
  body?: Record<string, JsonValue>;
  responseOffset?: number;
  responseRevision?: string;
};

const responseLimit = 32_768;

async function readApiResponse(data: unknown, httpStatus: number, offset: number, previousRevision?: string) {
  const json = JSON.stringify(data ?? null);
  if (!offset && JSON.stringify({ status: "ok", httpStatus, data }).length <= responseLimit) {
    return { status: "ok", httpStatus, data: JSON.parse(json) };
  }

  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  const revision = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (previousRevision && revision !== previousRevision) return { status: "unavailable", code: "api_response_changed" };
  if (offset >= json.length) return { status: "invalid_args", code: "invalid_response_offset" };

  let length = 28_000;
  for (;;) {
    const end = Math.min(offset + length, json.length);
    const result = {
      status: "partial", httpStatus, responseRevision: revision, responseOffset: offset,
      jsonChunk: json.slice(offset, end), nextResponseOffset: end < json.length ? end : null,
    };
    if (JSON.stringify(result).length <= responseLimit) return result;
    length = Math.floor(length / 2);
  }
}

export const adminAssistantApiCall = defineAITool({
  key: "admin.assistant.api.call",
  description: "Execute a discovered read-only Admin API operation as the signed-in administrator. Pass operationId and its query or JSON body. If the result is partial, repeat the same request with nextResponseOffset as responseOffset and the returned responseRevision. The jsonChunk fields are consecutive parts of the serialized data.",
  input: s.object({
    operationId: s.string().min(1).max(128),
    query: s.record(s.string(), s.json()).optional(),
    body: s.record(s.string(), s.json()).optional(),
    responseOffset: s.integer().min(1).optional(),
    responseRevision: s.string().pattern(/^[a-f0-9]{64}$/).optional(),
  }),
  create() {
    return async (input, { agent, callRoute, signal }) => {
      if (agent !== adminAssistantAgent || !callRoute) return { status: "unavailable" };
      const { operationId, query, body, responseOffset, responseRevision } = input as ApiInput;
      const entry = operations.get(operationId);
      if (!entry) return { status: "invalid_args", code: "operation_not_registered" };
      const { operation } = entry;
      if (JSON.stringify(input).length > 8_192 || (query && !operation.query) || (body && !operation.body) ||
          (responseOffset === undefined) !== (responseRevision === undefined)) {
        return { status: "invalid_args", code: "invalid_input" };
      }
      const queryEntries: [string, string | string[]][] = [];
      for (const [key, value] of Object.entries(query ?? {})) {
        if (!Object.hasOwn(operation.query?.properties ?? {}, key) || !isQueryValue(value)) {
          return { status: "invalid_args", code: "invalid_input" };
        }
        queryEntries.push([key, Array.isArray(value) ? value.map(String) : String(value)]);
      }

      try {
        const { result } = await callRoute(entry.specification, {
          ...(queryEntries.length ? { query: Object.fromEntries(queryEntries) } : {}),
          ...(body ? { body } : {}),
          signal,
        });
        if (result.type !== "json" || result.status < 200 || result.status >= 300) {
          if (result.type === "stream") await result.stream.cancel();
          return { status: "failed", code: "unexpected_api_response", httpStatus: result.status };
        }
        return await readApiResponse(result.data, result.status, responseOffset ?? 0, responseRevision);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof ServiceFailure) {
          return {
            status: error.code === "invalid_input" ? "invalid_args" : "failed",
            httpStatus: error.status,
            code: error.code,
            message: error.message,
            ...(error.code === "invalid_input" && error.details ? { details: error.details } : {}),
            ...(error.requestId ? { requestId: error.requestId } : {}),
          };
        }
        return { status: "failed", code: "api_request_failed" };
      }
    };
  },
});
