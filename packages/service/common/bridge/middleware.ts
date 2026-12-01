import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { BinaryBody, RequestContext } from "../route/controller.ts";
import { defineRouteMiddleware } from "../route/middleware.ts";
import {
  BRIDGE_CLOCK_SKEW_MS,
  HEADER_BRIDGE_META,
  HEADER_CONTENT_SHA256,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  INTERNAL_BRIDGE_PATH,
} from "@platform/remote/contracts.ts";
import { verifyOpsMac } from "../crypto/service.ts";
import { buildCanonicalPayload } from "@platform/remote/signature.ts";

const textEncoder = new TextEncoder();
const bridgeBodyBytes = new WeakMap<RequestContext, Uint8Array>();
const bridgeSigningKeys = new WeakMap<RequestContext, string>();

export function rememberBridgeSigningKey(ctx: RequestContext, key: string) {
  bridgeSigningKeys.set(ctx, key);
}

function isBinaryBody(value: unknown): value is BinaryBody {
  return Boolean(
    value &&
    typeof value === "object" &&
    "body" in value &&
    (value as BinaryBody).body instanceof ReadableStream,
  );
}

export async function getInternalRawBodyBytes(ctx: RequestContext): Promise<Uint8Array> {
  const cached = bridgeBodyBytes.get(ctx);
  if (cached) return cached;
  const bytes = await encodeRequestBody(ctx.body);
  bridgeBodyBytes.set(ctx, bytes);
  return bytes;
}

async function encodeRequestBody(body: unknown): Promise<Uint8Array> {
  if (isBinaryBody(body)) {
    return new Uint8Array(await new Response(body.body).arrayBuffer());
  }
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return textEncoder.encode(body);
  if (body === undefined || body === null) return new Uint8Array(0);
  return textEncoder.encode(JSON.stringify(body));
}

export const rejectUnavailableBridge = defineRouteMiddleware(async (ctx, next) => {
  if (isRemoteProxyEnabled(ctx.app.platform.environment)) {
    return ctx.fail(404, "route_not_found", "Route not found");
  }
  try {
    await ctx.app.crypto();
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === "APP_KEY is not configured" ||
        error.message === "APP_KEY must contain at least 32 bytes" ||
        error.message === "OPS_KEY is not configured")
    ) {
      return ctx.fail(404, "route_not_found", "Route not found");
    }
    throw error;
  }
  return next();
});

export const verifyBridgeSignature = defineRouteMiddleware(async (ctx, next) => {
  const signer = await ctx.app.crypto();
  const timestamp = ctx.headers.get(HEADER_TIMESTAMP);
  const nonce = ctx.headers.get(HEADER_NONCE);
  const contentSha256 = ctx.headers.get(HEADER_CONTENT_SHA256);
  const signature = ctx.headers.get(HEADER_SIGNATURE);
  const metaHeader = ctx.headers.get(HEADER_BRIDGE_META) ?? undefined;

  if (!timestamp || !nonce || !contentSha256 || !signature) {
    return ctx.fail(
      401,
      "bridge_unauthorized",
      "Missing bridge authentication headers",
    );
  }

  const parsedTimestamp = Number(timestamp);
  const now = Date.now();
  if (
    !Number.isSafeInteger(parsedTimestamp) ||
    Math.abs(now - parsedTimestamp) > BRIDGE_CLOCK_SKEW_MS
  ) {
    return ctx.fail(
      401,
      "bridge_timestamp_expired",
      "Bridge timestamp is outside the allowed 60s window",
    );
  }

  const payload = buildCanonicalPayload({
    method: "POST",
    path: INTERNAL_BRIDGE_PATH,
    timestamp,
    nonce,
    contentSha256,
    ...(metaHeader !== undefined ? { metaHeader } : {}),
  });
  const signingKey = bridgeSigningKeys.get(ctx);
  const validSignature = signingKey
    ? await verifyOpsMac(signingKey, payload, signature)
    : await signer.verify(payload, signature);
  if (!validSignature) {
    return ctx.fail(
      401,
      "bridge_invalid_signature",
      "Invalid bridge HMAC signature",
    );
  }

  const bodyBytes = await getInternalRawBodyBytes(ctx);
  const actualSha256 = await signer.sha256(bodyBytes);
  if (actualSha256 !== contentSha256.toLowerCase()) {
    return ctx.fail(
      401,
      "bridge_body_hash_mismatch",
      "Bridge payload SHA-256 mismatch",
    );
  }

  const nonceHash = await signer.sha256(textEncoder.encode(nonce));
  const coordination = await ctx.app.coordination();
  if (!(await coordination.claim(`bridge:nonce:${nonceHash}`, BRIDGE_CLOCK_SKEW_MS * 2 + 1))) {
    return ctx.fail(
      401,
      "bridge_replay_detected",
      "Bridge request nonce replay detected",
    );
  }

  return next();
});
