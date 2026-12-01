import { readTrimmedString } from "@platform/environment/read.ts";
import { MIN_OPS_KEY_LENGTH } from "@platform/environment/ops-key.ts";
import {
  cryptoPurposePattern,
  type CryptoPurpose,
  type CryptoService,
} from "./contracts.ts";

const encoder = new TextEncoder();
const subtle = globalThis.crypto.subtle;
const salt = encoder.encode("sitenera:crypto:v1");

export function createCryptoService(
  input: Readonly<{
    appKey?: string;
    opsKey?: string;
    domainKeys?: Readonly<Record<string, string>>;
  }>,
): CryptoService {
  const app = readAppKey(input.appKey);
  const opsKey = readOpsKey(input.opsKey);
  if (app.value === undefined && opsKey === undefined) {
    throw app.error ?? new Error("APP_KEY is not configured");
  }
  const appKey = app.value;
  const appKeyError = app.error;
  const domainKeys = validateDomainKeys(input.domainKeys);
  let root: Promise<CryptoKey> | undefined;
  let opsHmac: Promise<CryptoKey> | undefined;
  const rootKey = () => {
    if (appKeyError) throw appKeyError;
    if (appKey === undefined) throw new Error("APP_KEY is not configured");
    root ??= subtle
      .importKey("raw", encoder.encode(appKey), "HKDF", false, ["deriveKey"])
      .catch((error: unknown) => {
        root = undefined;
        throw error;
      });
    return root;
  };
  const encryptionKeys = new Map<string, Promise<CryptoKey>>();
  const digestKeys = new Map<string, Promise<CryptoKey>>();
  const domainDigestKeys = new Map<string, Promise<CryptoKey>>();

  const deriveEncryptionKey = (purpose: string) =>
    memoizedKey(encryptionKeys, purpose, async () =>
      subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(`encrypt:${purpose}`) },
        await rootKey(),
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ),
    );
  const deriveDigestKey = (purpose: string) =>
    memoizedKey(digestKeys, purpose, async () =>
      subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(`digest:${purpose}`) },
        await rootKey(),
        { name: "HMAC", hash: "SHA-256", length: 256 },
        false,
        ["sign"],
      ),
    );
  const resolveDomainDigestKey = (domain: string) => {
    assertPurpose(domain);
    const domainSecret = domainKeys?.[domain];
    if (!domainSecret) {
      throw new Error(`Crypto digest domain is not configured: ${domain}`);
    }
    return memoizedKey(domainDigestKeys, domain, () =>
      subtle.importKey(
        "raw",
        encoder.encode(domainSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );
  };
  const opsHmacKey = () => {
    if (opsKey === undefined) throw new Error("OPS_KEY is not configured");
    opsHmac ??= subtle
      .importKey(
        "raw",
        encoder.encode(opsKey),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      )
      .catch((error: unknown) => {
        opsHmac = undefined;
        throw error;
      });
    return opsHmac;
  };

  return Object.freeze({
    async encrypt(value: string, purpose: string) {
      assertValue(value);
      const additionalData = purposeBytes(purpose);
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData },
        await deriveEncryptionKey(purpose),
        encoder.encode(value),
      );
      return `v1.${base64(iv)}.${base64(new Uint8Array(encrypted))}`;
    },
    async decrypt(value: string, purpose: string) {
      const parsed = readEncrypted(value);
      return new TextDecoder().decode(
        await subtle.decrypt(
          { name: "AES-GCM", iv: parsed.iv as BufferSource, additionalData: purposeBytes(purpose) },
          await deriveEncryptionKey(purpose),
          parsed.encrypted as BufferSource,
        ),
      );
    },
    async digest(value: string, purpose: CryptoPurpose) {
      assertValue(value);
      const resolved = resolveDigestPurpose(purpose);
      const signed = new Uint8Array(
        await subtle.sign(
          "HMAC",
          resolved.domain === undefined
            ? await deriveDigestKey(resolved.purpose)
            : await resolveDomainDigestKey(resolved.domain),
          encoder.encode(value),
        ),
      );
      return resolved.domain === undefined
        ? base64(signed)
        : [...signed].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    },
    hasOpsKey() {
      return opsKey !== undefined;
    },
    async sha256(bytes: Uint8Array) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await subtle.digest("SHA-256", copy.buffer);
      return bytesToHex(new Uint8Array(digest));
    },
    async sign(message: string) {
      const signed = await subtle.sign("HMAC", await opsHmacKey(), encoder.encode(message));
      return bytesToHex(new Uint8Array(signed));
    },
    async verify(message: string, signature: string) {
      const key = await opsHmacKey();
      const signatureBytes = hexToBytes(signature);
      if (!signatureBytes || signatureBytes.byteLength !== 32) return false;
      const copy = new Uint8Array(signatureBytes.byteLength);
      copy.set(signatureBytes);
      return subtle.verify("HMAC", key, copy.buffer, encoder.encode(message));
    },
    hashPassword,
    verifyPassword,
  });
}

export async function verifyOpsMac(opsKey: string, message: string, signature: string): Promise<boolean> {
  if (opsKey.length < MIN_OPS_KEY_LENGTH) return false;
  const signatureBytes = hexToBytes(signature);
  if (!signatureBytes || signatureBytes.byteLength !== 32) return false;
  const key = await subtle.importKey(
    "raw",
    encoder.encode(opsKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const copy = new Uint8Array(signatureBytes.byteLength);
  copy.set(signatureBytes);
  return subtle.verify("HMAC", key, copy.buffer, encoder.encode(message));
}

function readAppKey(key: unknown): Readonly<{ value?: string; error?: Error }> {
  if (key === undefined) return {};
  if (typeof key !== "string") throw new Error("APP_KEY must be a string");
  const text = key.trim();
  if (!text) return { error: new Error("APP_KEY is not configured") };
  if (encoder.encode(text).byteLength < 32) {
    return { error: new Error("APP_KEY must contain at least 32 bytes") };
  }
  return { value: text };
}

function readOpsKey(value: unknown): string | undefined {
  const secret = readTrimmedString(value, "OPS_KEY");
  if (!secret || secret.length < MIN_OPS_KEY_LENGTH) return undefined;
  return secret;
}

const passwordIterations = 100_000;
const passwordAlgorithm = "pbkdf2-sha256";

async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("Password must not be empty");
  }
  const saltBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePasswordBits(password, saltBytes, passwordIterations);
  return `${passwordAlgorithm}$${passwordIterations}$${bytesToHex(saltBytes)}$${bytesToHex(hash)}`;
}

async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0 || typeof passwordHash !== "string") {
    return false;
  }
  const parts = passwordHash.split("$");
  if (parts.length !== 4 || parts[0] !== passwordAlgorithm) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > passwordIterations) return false;
  const saltBytes = hexToBytes(parts[2] ?? "");
  const expected = hexToBytes(parts[3] ?? "");
  if (!saltBytes || saltBytes.byteLength !== 16 || !expected || expected.byteLength !== 32) return false;
  const actual = await derivePasswordBits(password, saltBytes, iterations);
  return timingSafeEqual(actual, expected);
}

async function derivePasswordBits(password: string, saltBytes: Uint8Array, iterations: number) {
  const salt = new Uint8Array(saltBytes.byteLength);
  salt.set(saltBytes);
  const key = await subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  let diff = 0;
  for (let index = 0; index < left.byteLength; index += 1) diff |= left[index]! ^ right[index]!;
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function validateDomainKeys(domainKeys: Readonly<Record<string, string>> | undefined) {
  if (!domainKeys) return undefined;
  const copy: Record<string, string> = {};
  for (const [domain, secret] of Object.entries(domainKeys)) {
    assertPurpose(domain);
    const text = typeof secret === "string" ? secret.trim() : "";
    if (!text) throw new Error(`Crypto digest domain is not configured: ${domain}`);
    if (encoder.encode(text).byteLength < 32) {
      throw new Error(`${domain} digest secret must contain at least 32 bytes`);
    }
    copy[domain] = text;
  }
  return Object.freeze(copy);
}

function resolveDigestPurpose(
  purpose: CryptoPurpose,
): Readonly<{ purpose: string; domain?: string }> {
  if (typeof purpose === "string") {
    assertPurpose(purpose);
    return { purpose };
  }
  if (!purpose || typeof purpose !== "object" || Array.isArray(purpose)) {
    throw new Error("Invalid crypto purpose");
  }
  assertPurpose(purpose.domain);
  assertPurpose(purpose.purpose);
  return { purpose: purpose.purpose, domain: purpose.domain };
}

function readEncrypted(value: string): Readonly<{ iv: Uint8Array; encrypted: Uint8Array }> {
  if (typeof value !== "string") throw new Error("Invalid encrypted value");
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    throw new Error("Invalid encrypted value");
  }
  try {
    const iv = unbase64(parts[1]);
    const encrypted = unbase64(parts[2]);
    if (iv.byteLength !== 12 || encrypted.byteLength < 16) {
      throw new Error("Invalid encrypted value");
    }
    return { iv, encrypted };
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid encrypted value") throw error;
    throw new Error("Invalid encrypted value", { cause: error });
  }
}

function memoizedKey(
  keys: Map<string, Promise<CryptoKey>>,
  purpose: string,
  create: () => Promise<CryptoKey>,
) {
  assertPurpose(purpose);
  const existing = keys.get(purpose);
  if (existing) return existing;
  const created = Promise.resolve()
    .then(create)
    .catch((error: unknown) => {
      keys.delete(purpose);
      throw error;
    });
  keys.set(purpose, created);
  return created;
}

function purposeBytes(purpose: string) {
  assertPurpose(purpose);
  return encoder.encode(purpose);
}

function assertPurpose(value: unknown): asserts value is string {
  if (typeof value !== "string" || !cryptoPurposePattern.test(value)) {
    throw new Error("Invalid crypto purpose");
  }
}

function assertValue(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Crypto value must not be empty");
  }
}

function base64(value: Uint8Array) {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function unbase64(value: string) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
