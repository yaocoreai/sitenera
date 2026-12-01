import { MIN_OPS_KEY_LENGTH } from "@platform/environment/ops-key.ts";
import type { JsonValue } from "@platform/schema/index.ts";

export const opsAccessConfigKey = "bridge.ops";

const opsKeyPrefix = "ops-";
const maskHead = 11;
const maskTail = 6;

export type OpsAccessState = Readonly<{
  enabled: boolean;
  key?: string;
}>;

export type OpsAccessView = Readonly<{
  enabled: boolean;
  hint?: string;
}>;

export function maskOpsKey(key: string): string {
  if (key.length <= maskHead + maskTail) return `${key.slice(0, Math.min(4, key.length))}***`;
  return `${key.slice(0, maskHead)}***${key.slice(-maskTail)}`;
}

export function createOpsKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${opsKeyPrefix}${hex}`;
}

export function readOpsAccessState(value: unknown): OpsAccessState | undefined {
  if (value === true || value === false) return { enabled: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!("enabled" in value) || typeof value.enabled !== "boolean") return undefined;
  const raw = "key" in value && typeof value.key === "string" ? value.key : undefined;
  const key = raw && raw.length >= MIN_OPS_KEY_LENGTH ? raw : undefined;
  return { enabled: value.enabled, ...(key ? { key } : {}) };
}

export function opsAccessView(state: OpsAccessState | undefined): OpsAccessView {
  if (!state?.enabled && !state?.key) return { enabled: false };
  return {
    enabled: state?.enabled === true,
    ...(state?.key ? { hint: maskOpsKey(state.key) } : {}),
  };
}

export function redactOpsConfigValue(value: JsonValue): JsonValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as { [key: string]: JsonValue };
  if (typeof record.key !== "string") return value;
  return { ...record, key: maskOpsKey(record.key) };
}
