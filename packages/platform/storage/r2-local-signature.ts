import { s, SchemaParseError, type Infer } from "@platform/schema/index.ts";

export const localR2UploadTargetSchema = s.object({
  key: s.string().min(1).max(1_024),
  expiresAt: s.integer().min(1),
  sizeBytes: s.integer().min(1).optional(),
  contentType: s.string().min(1).max(1_024).optional(),
  metadata: s.record(s.string().min(1).max(1_024), s.string().max(8_192)).maxProperties(128).optional(),
  writeId: s.string().min(1).max(1_024).optional(),
  uploadId: s.string().min(1).max(1_024).optional(),
  partNumber: s.integer().min(1).optional(),
});

export type LocalR2UploadTarget = Infer<typeof localR2UploadTargetSchema>;

export function encodeLocalR2UploadTarget(target: LocalR2UploadTarget): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(target))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function decodeLocalR2UploadTarget(value: string | null): LocalR2UploadTarget {
  if (!value) throw new TypeError("Missing R2 upload target");
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  let input: unknown;
  try {
    input = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")), (character) =>
          character.charCodeAt(0),
        ),
      ),
    );
  } catch (error) {
    throw new TypeError("Invalid R2 upload target encoding", { cause: error });
  }
  const parsed = localR2UploadTargetSchema.safeParse(input);
  if (!parsed.success) throw new SchemaParseError(parsed.issues);
  return parsed.data;
}

export async function signLocalR2UploadTarget(target: LocalR2UploadTarget, secret: string) {
  return hex(await crypto.subtle.sign("HMAC", await key(secret), bytes(canonical(target))));
}

export async function verifyLocalR2UploadTarget(target: LocalR2UploadTarget, signature: string, secret: string) {
  if (!/^[a-f0-9]{64}$/.test(signature) || target.expiresAt <= Math.floor(Date.now() / 1000)) return false;
  return crypto.subtle.verify("HMAC", await key(secret), fromHex(signature), bytes(canonical(target)));
}

function canonical(target: LocalR2UploadTarget) {
  return JSON.stringify([
    "local-r2-upload",
    target.key,
    target.expiresAt,
    target.contentType ?? null,
    Object.entries(target.metadata ?? {}).sort(([left], [right]) => left.localeCompare(right)),
    target.uploadId ?? null,
    target.partNumber ?? null,
    target.sizeBytes ?? null,
    ...(target.writeId === undefined ? [] : [target.writeId]),
  ]);
}

function key(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

const bytes = (value: string) => new TextEncoder().encode(value);
const hex = (value: ArrayBuffer) =>
  [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string) =>
  Uint8Array.from(value.match(/../g) ?? [], (part) => Number.parseInt(part, 16));
