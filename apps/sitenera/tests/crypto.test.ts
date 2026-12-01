import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";

const rootKey = "0123456789abcdef0123456789abcdef";
const otherRootKey = "fedcba9876543210fedcba9876543210";
const domainKey = "analytics-identity-secret-32bytes";
const purpose = "challenge.ticket-token";

describe("crypto", () => {
  it("encrypts and decrypts with the same purpose", async () => {
    const service = createCryptoService({ appKey: rootKey });
    const first = await service.encrypt("ticket-1", purpose);
    const second = await service.encrypt("ticket-1", purpose);
    assert.match(first, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.notEqual(first, second);
    assert.equal(await service.decrypt(first, purpose), "ticket-1");
    assert.equal(await service.decrypt(second, purpose), "ticket-1");
  });

  it("rejects a different purpose, a tampered ciphertext, and an empty value", async () => {
    const service = createCryptoService({ appKey: rootKey });
    const encrypted = await service.encrypt("ticket-1", purpose);
    await assert.rejects(() => service.decrypt(encrypted, "challenge.slider"));
    const [version, iv, ciphertext] = encrypted.split(".");
    await assert.rejects(() => service.decrypt(`${version}.${iv}.${ciphertext}aa`, purpose));
    await assert.rejects(() => service.decrypt("v1.bad", purpose), /Invalid encrypted value/);
    await assert.rejects(() => service.decrypt(`v1.*.${ciphertext}`, purpose), /Invalid encrypted value/);
    await assert.rejects(() => service.decrypt(`v1.YQ.${ciphertext}`, purpose), /Invalid encrypted value/);
    await assert.rejects(() => service.encrypt("", purpose), /Crypto value must not be empty/);
    await assert.rejects(
      () => service.encrypt("ticket-1", "Bad_Purpose"),
      /Invalid crypto purpose/,
    );
  });

  it("digests with the root key and with a domain key", async () => {
    const service = createCryptoService({
      appKey: rootKey,
      domainKeys: { "analytics-identity": domainKey },
    });
    const first = await service.digest("user@example.com", "challenge.email-index");
    const second = await service.digest("user@example.com", "challenge.email-index");
    const other = await service.digest("user@example.com", "challenge.client-index");
    assert.equal(first, second);
    assert.notEqual(first, other);
    assert.match(first, /^[A-Za-z0-9_-]+$/);
    assert.equal(first.includes("="), false);

    const domainDigest = await service.digest("user-1", {
      domain: "analytics-identity",
      purpose: "user",
    });
    assert.equal(
      await service.digest("user-1", { domain: "analytics-identity", purpose: "guest" }),
      domainDigest,
    );
    assert.match(domainDigest, /^[0-9a-f]{64}$/);
    const sameDomain = createCryptoService({
      appKey: otherRootKey,
      domainKeys: { "analytics-identity": domainKey },
    });
    assert.equal(
      await sameDomain.digest("user-1", { domain: "analytics-identity", purpose: "user" }),
      domainDigest,
    );
    await assert.rejects(
      () => service.digest("user-1", { domain: "missing-domain", purpose: "user" }),
      /Crypto digest domain is not configured: missing-domain/,
    );
    await assert.rejects(
      () => service.digest("user-1", { domain: "analytics-identity" } as never),
      /Invalid crypto purpose/,
    );
    await assert.rejects(() => service.digest("user-1", null as never), /Invalid crypto purpose/);
  });

  it("locks the derivation and ignores later changes to the domain key", async () => {
    const stableKey = "a-development-test-key-with-at-least-32-bytes";
    const stableDomain = "site-secret-with-at-least-thirty-two-characters";
    const domainKeys = { "analytics-identity": stableDomain };
    const service = createCryptoService({ appKey: stableKey, domainKeys });
    assert.equal(
      await service.digest("same", "contact.email-index"),
      "SK726t4e4hmNm2fxgwS8Yk0TL-OgEiQtnanu6iyz414",
    );
    const identity = "site-1:user:user-1";
    assert.equal(
      await service.digest(identity, { domain: "analytics-identity", purpose: "user" }),
      createHmac("sha256", stableDomain).update(identity).digest("hex"),
    );
    domainKeys["analytics-identity"] = otherRootKey;
    assert.equal(
      await service.digest(identity, { domain: "analytics-identity", purpose: "user" }),
      createHmac("sha256", stableDomain).update(identity).digest("hex"),
    );
    assert.equal(
      await service.decrypt(
        "v1.BwcHBwcHBwcHBwcH.pt9wFZ3UBXLF511BABqdtvmOB5wx72_0FBgt2Q-eWdk",
        "ai.provider-credential",
      ),
      "provider-api-key",
    );
    const encrypted = await service.encrypt("\u5bc6\u94a5", purpose);
    assert.equal(encrypted.includes("\u5bc6\u94a5"), false);
    assert.equal(await service.decrypt(encrypted, purpose), "\u5bc6\u94a5");
    const wrongKey = createCryptoService({ appKey: otherRootKey });
    await assert.rejects(() => wrongKey.decrypt(encrypted, purpose));
  });

  it("opens the capability from APP_KEY and domain environment variables", async () => {
    const app = createServiceAppContext({
      environment: {
        NODE_ENV: "test",
        APP_KEY: `  ${rootKey}`,
        CRYPTO_DOMAIN_ANALYTICS_IDENTITY: domainKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    assert.equal(app.secrets.appKey, rootKey);
    assert.deepEqual(app.secrets.cryptoDomainKeys, {
      "analytics-identity": domainKey,
    });
    const service = await app.crypto();
    assert.equal(await app.crypto(), service);
    assert.equal(await service.decrypt(await service.encrypt("ok", purpose), purpose), "ok");
    const digest = await service.digest("user-1", {
      domain: "analytics-identity",
      purpose: "user",
    });
    assert.match(digest, /^[0-9a-f]{64}$/);
  });

  it("fails when the key is missing, too short, or a domain name is invalid", async () => {
    const missing = createServiceAppContext({
      environment: { NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    await assert.rejects(() => missing.crypto(), /APP_KEY is not configured/);
    assert.throws(
      () => createCryptoService({ appKey: "short-key" }),
      /APP_KEY must contain at least 32 bytes/,
    );
    assert.throws(
      () =>
        createCryptoService({
          appKey: rootKey,
          domainKeys: { "analytics-identity": "short" },
        }),
      /analytics-identity digest secret must contain at least 32 bytes/,
    );
    assert.throws(
      () =>
        createServiceAppContext({
          environment: {
            NODE_ENV: "test",
            CRYPTO_DOMAIN_bad: domainKey,
          },
          deployment: "standalone",
          mode: "test",
        }),
      /Invalid crypto domain environment name: CRYPTO_DOMAIN_bad/,
    );
    assert.throws(
      () =>
        createServiceAppContext({
          environment: {
            NODE_ENV: "test",
            APP_KEY: rootKey,
            CRYPTO_DOMAIN_AB: domainKey,
          },
          deployment: "standalone",
          mode: "test",
        }),
      /Invalid crypto domain: ab/,
    );
    assert.throws(
      () =>
        createServiceAppContext({
          environment: { NODE_ENV: "test", APP_KEY: 1 },
          deployment: "standalone",
          mode: "test",
        }),
      /APP_KEY must be a string/,
    );
    assert.throws(
      () =>
        createServiceAppContext({
          environment: {
            NODE_ENV: "test",
            APP_KEY: rootKey,
            CRYPTO_DOMAIN_ANALYTICS_IDENTITY: 1,
          },
          deployment: "standalone",
          mode: "test",
        }),
      /CRYPTO_DOMAIN_ANALYTICS_IDENTITY must be a string/,
    );
    assert.throws(
      () => createCryptoService({ appKey: "é".repeat(15) }),
      /APP_KEY must contain at least 32 bytes/,
    );
    assert.throws(
      () => createCryptoService({ appKey: 1 as never }),
      /APP_KEY must be a string/,
    );
    assert.throws(
      () =>
        createCryptoService({
          appKey: rootKey,
          domainKeys: { "analytics-identity": " ".repeat(32) },
        }),
      /Crypto digest domain is not configured: analytics-identity/,
    );
    const byteKey = createCryptoService({ appKey: "é".repeat(16) });
    assert.equal(await byteKey.decrypt(await byteKey.encrypt("ok", purpose), purpose), "ok");
    const encryption = createCryptoService({ appKey: rootKey });
    assert.equal(encryption.hasOpsKey(), false);
    assert.equal(
      await encryption.sha256(new TextEncoder().encode("ping")),
      createHash("sha256").update("ping").digest("hex"),
    );
    await assert.rejects(() => encryption.sign("canonical"), /OPS_KEY is not configured/);
    const opsOnly = createCryptoService({ opsKey: rootKey });
    assert.equal(opsOnly.hasOpsKey(), true);
    const signed = await opsOnly.sign("canonical");
    assert.equal(signed, createHmac("sha256", rootKey).update("canonical").digest("hex"));
    assert.equal(await opsOnly.verify("canonical", signed), true);
    assert.equal(await opsOnly.verify("canonical", "ab".repeat(32)), false);
    await assert.rejects(() => opsOnly.encrypt("ok", purpose), /APP_KEY is not configured/);
    const opened = createServiceAppContext({
      environment: { NODE_ENV: "test", OPS_KEY: rootKey },
      deployment: "standalone",
      mode: "test",
    });
    const fromApp = await opened.crypto();
    assert.equal(await fromApp.sign("canonical"), signed);
    const blank = createServiceAppContext({
      environment: {
        NODE_ENV: "test",
        APP_KEY: "   ",
        CRYPTO_DOMAIN_ANALYTICS_IDENTITY: "   ",
        CRYPTO_DOMAIN_bad: "",
        CRYPTO_DOMAIN_AB: "   ",
      },
      deployment: "standalone",
      mode: "test",
    });
    assert.equal(blank.secrets.appKey, undefined);
    assert.equal(blank.secrets.cryptoDomainKeys, undefined);
    await assert.rejects(() => blank.crypto(), /APP_KEY is not configured/);
    await assert.rejects(() => missing.crypto(), /APP_KEY is not configured/);
  });

  it("hashes passwords independently of APP_KEY", async () => {
    const first = createCryptoService({ appKey: rootKey });
    const second = createCryptoService({ appKey: otherRootKey });
    const hash = await first.hashPassword("secret-password");
    assert.match(hash, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.equal(await first.verifyPassword("secret-password", hash), true);
    assert.equal(await second.verifyPassword("secret-password", hash), true);
    assert.equal(await first.verifyPassword("other-password", hash), false);
    assert.equal(await first.verifyPassword("secret-password", "pbkdf2-sha256$1$00$00"), false);
    assert.notEqual(await first.hashPassword("secret-password"), hash);
    await assert.rejects(() => first.hashPassword(""), /Password must not be empty/);
  });
});
