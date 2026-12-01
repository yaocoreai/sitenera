import { storageInstanceKey, storageLogicalPath } from "./upload-ticket.ts";

export type StorageReadPurpose = "preview" | "download" | "share";
export type StorageReadDisposition = "inline" | "attachment";
type ReadPayload = Readonly<{
  storageKey: string;
  deliveryPath: string;
  visibility: "public" | "private";
  purpose: StorageReadPurpose;
  disposition: StorageReadDisposition;
  expiresAt: string;
}>;

export const storageReadUrlPurpose = "storage.read-url";

export async function createStorageReadUrl(
  input: ReadPayload & Readonly<{ sign(canonical: string): Promise<string> }>,
) {
  const payload = normalize(input);
  const signature = await input.sign(canonical(payload));
  const query = new URLSearchParams({
    storageKey: payload.storageKey,
    deliveryPath: payload.deliveryPath,
    visibility: payload.visibility,
    purpose: payload.purpose,
    disposition: payload.disposition,
    expiresAt: payload.expiresAt,
    signature,
  });
  return `/_/public/storage/read?${query}`;
}

export async function verifyStorageReadUrl(
  input: ReadPayload & Readonly<{ sign(canonical: string): Promise<string>; signature: unknown }>,
) {
  const payload = normalize(input);
  if (Date.parse(payload.expiresAt) < Date.now()) return "expired" as const;
  if (typeof input.signature !== "string") return "invalid" as const;
  const expected = await input.sign(canonical(payload));
  return constantTimeEqual(expected, input.signature)
    ? ("ok" as const)
    : ("invalid" as const);
}

export function resolveReadExpiry(expiresAt: unknown, ttlSeconds: unknown) {
  if (expiresAt !== undefined) {
    if (
      typeof expiresAt !== "string" ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      Date.parse(expiresAt) <= Date.now()
    )
      throw new TypeError("Invalid Storage read URL expiresAt");
    return new Date(expiresAt).toISOString();
  }
  const ttl = ttlSeconds ?? 900;
  if (!Number.isSafeInteger(ttl) || Number(ttl) < 1 || Number(ttl) > 86_400)
    throw new TypeError("Invalid Storage read URL ttlSeconds");
  return new Date(Date.now() + Number(ttl) * 1000).toISOString();
}

export function readPurpose(value: unknown): StorageReadPurpose {
  if (value === "preview" || value === "download" || value === "share")
    return value;
  throw new TypeError("Invalid Storage read URL purpose");
}

export function readDisposition(
  value: unknown,
  purpose: StorageReadPurpose,
): StorageReadDisposition {
  if (value === undefined)
    return purpose === "download" ? "attachment" : "inline";
  if (value === "inline" || value === "attachment") return value;
  throw new TypeError("Invalid Storage read URL disposition");
}

function canonicalExpiresAt(value: string) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError("Invalid Storage read URL expiresAt");
  return new Date(parsed).toISOString();
}

function normalize(input: ReadPayload): ReadPayload {
  return {
    storageKey: storageInstanceKey(input.storageKey),
    deliveryPath: storageLogicalPath(input.deliveryPath),
    visibility:
      input.visibility === "public" || input.visibility === "private"
        ? input.visibility
        : invalid("visibility"),
    purpose: readPurpose(input.purpose),
    disposition: readDisposition(input.disposition, input.purpose),
    expiresAt: canonicalExpiresAt(input.expiresAt),
  };
}
function canonical(payload: ReadPayload) {
  return [
    "v1",
    payload.storageKey,
    payload.deliveryPath,
    payload.visibility,
    payload.purpose,
    payload.disposition,
    payload.expiresAt,
  ].join("\n");
}
function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
function invalid(field: string): never {
  throw new TypeError(`Invalid Storage read URL ${field}`);
}
