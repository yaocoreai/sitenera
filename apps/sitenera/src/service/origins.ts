import { readOptionalListenPort, readServiceOrigins } from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";

export function resolveAllowedOrigins(environment: Readonly<Record<string, unknown>>): readonly string[] {
  const configured = readServiceOrigins(environment);
  if (!isRemoteProxyEnabled(environment)) return configured;
  const merged = new Set<string>(configured);
  merged.add("http://localhost:3000");
  merged.add("http://localhost:3001");
  const port = readOptionalListenPort(environment, "PORT");
  if (port !== undefined) merged.add(`http://localhost:${port}`);
  return Object.freeze([...merged]);
}
