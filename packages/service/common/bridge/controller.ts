import type { RequestContext } from "../route/controller.ts";
import { HEADER_BRIDGE_META } from "@platform/remote/contracts.ts";
import { getInternalRawBodyBytes } from "./middleware.ts";
import { executeInternalBridgeBinary, executeInternalBridgeJson } from "./service.ts";

export async function handleInternalBridge(ctx: RequestContext) {
  const metaHeader = ctx.headers.get(HEADER_BRIDGE_META) ?? undefined;
  if (metaHeader !== undefined) {
    return executeInternalBridgeBinary(ctx, metaHeader, await getInternalRawBodyBytes(ctx));
  }
  if (!ctx.body || typeof ctx.body !== "object" || Array.isArray(ctx.body)) {
    return ctx.fail(400, "bridge_invalid_json", "Invalid JSON payload in bridge request");
  }
  return executeInternalBridgeJson(ctx, ctx.body);
}
