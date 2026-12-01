import {
  readCommaSeparated,
  readFlag,
  readOptionalOpsKey,
  readOptionalString,
} from "@platform/environment/read.ts";
import { MIN_OPS_KEY_LENGTH } from "@platform/environment/ops-key.ts";

export type RemoteBridgeConfig = {
  origin: string;
  opsKey: string;
  fetchImpl: typeof fetch;
};

export function isRemoteProxyEnabled(environment: Readonly<Record<string, unknown>>): boolean {
  return readFlag(environment.SERVICE_REMOTE_PROXY, "SERVICE_REMOTE_PROXY");
}

export function resolveRemoteOrigin(
  environment: Readonly<Record<string, unknown>>,
): string | undefined {
  const explicit = readOptionalString(environment.REMOTE_SERVICE_ORIGIN, "REMOTE_SERVICE_ORIGIN");
  if (explicit) return normalizeOrigin(explicit);
  const origin = readCommaSeparated(environment.SERVICE_ORIGINS, "SERVICE_ORIGINS")[0];
  return origin ? normalizeOrigin(origin) : undefined;
}

export function resolveRemoteBridgeConfig(
  environment: Readonly<Record<string, unknown>>,
): RemoteBridgeConfig {
  const opsKey = readOptionalOpsKey(environment.OPS_KEY);
  if (!opsKey) {
    throw new Error(
      `Remote bridge requires OPS_KEY with at least ${MIN_OPS_KEY_LENGTH} characters in environment`,
    );
  }
  const origin = resolveRemoteOrigin(environment);
  if (!origin) {
    throw new Error(
      "Remote bridge requires REMOTE_SERVICE_ORIGIN or SERVICE_ORIGINS in environment",
    );
  }
  const customFetch = environment.__REMOTE_BRIDGE_FETCH__;
  const fetchImpl = typeof customFetch === "function"
    ? (customFetch as typeof fetch)
    : globalThis.fetch.bind(globalThis);
  return { origin, opsKey, fetchImpl };
}

function normalizeOrigin(origin: string): string {
  return new URL(origin).origin;
}
