import { INTERNAL_BRIDGE_PATH } from "@platform/remote/contracts.ts";
export function isInternalBridgeRequest(request: Request): boolean {
  const url = new URL(request.url);
  return url.pathname === INTERNAL_BRIDGE_PATH;
}
