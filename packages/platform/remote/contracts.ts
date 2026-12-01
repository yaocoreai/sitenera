import type { DatabaseConstraintKind } from "@platform/database/error.ts";

export const BRIDGE_SERVICE_PATH = "/internal/bridge/exec";
export const INTERNAL_BRIDGE_PATH = `/_${BRIDGE_SERVICE_PATH}`;

export const HEADER_TIMESTAMP = "x-sitenera-timestamp";
export const HEADER_NONCE = "x-sitenera-nonce";
export const HEADER_CONTENT_SHA256 = "x-sitenera-content-sha256";
export const HEADER_BRIDGE_META = "x-sitenera-bridge-meta";
export const HEADER_SIGNATURE = "x-sitenera-signature";
export const HEADER_STORAGE_META = "x-sitenera-storage-meta";

export const BRIDGE_CLOCK_SKEW_MS = 60_000;
export { MIN_OPS_KEY_LENGTH } from "@platform/environment/ops-key.ts";

export type BridgeCallStep =
  | Readonly<{ method: string; args?: readonly unknown[] }>
  | Readonly<{ property: string }>;

export type BridgeCall = Readonly<{
  capability: string;
  steps: readonly BridgeCallStep[];
}>;

export type BridgePingRequest = Readonly<{ ping: true }>;

export type BridgeRequest = BridgePingRequest | BridgeCall;

export type BridgeBinaryCall = Readonly<{
  capability: string;
  method: string;
  args?: readonly unknown[];
  bodyArg?: number;
}>;

export function packCapabilityCall(
  capability: string,
  method: string,
  args: readonly unknown[] = [],
): BridgeCall {
  return { capability, steps: [{ method, args }] };
}

export function isBridgePing(value: unknown): value is BridgePingRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.ping === true && Object.keys(record).length === 1;
}

export type BridgeStorageObjectMeta = {
  size?: number;
  contentType?: string;
  etag?: string;
  checksumSha256?: string;
  body?: null;
};

export type BridgeConstraintPayload = {
  kind: DatabaseConstraintKind;
  table?: string;
  columns: readonly string[];
  constraint?: string;
};

export type BridgeErrorPayload = {
  code: string;
  message: string;
  name?: string;
  details?: unknown;
  constraint?: BridgeConstraintPayload;
};

export type BridgePingResult = {
  publicStorageBase?: string | null;
  deployment: string;
  appName: string;
  databases: readonly string[];
};

export type { RemoteBridgeConfig } from "@platform/remote/env.ts";
