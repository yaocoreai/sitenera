# Service Cryptography

## Description

`app.crypto()` provides purpose-separated encryption, digests, password hashing, and signatures. See [Environment Variables](environment.md) for key configuration.

## How It Works

`encrypt` and `decrypt` use AES-GCM keys derived from `APP_KEY` for each purpose; decryption must use the same purpose. A string-purpose `digest` derives an HMAC-SHA256 key from the root key; a domain-purpose digest uses a separate `CRYPTO_DOMAIN_<NAME>` key. `sign` and `verify` use `OPS_KEY` independently of `APP_KEY`; `sha256` calculates an unkeyed digest of bytes.

`hashPassword` and `verifyPassword` use PBKDF2-SHA256 with a random salt, independently of the root key. Changing `APP_KEY` affects existing ciphertext and session digests that depend on it, but not password hashes. Theme editing tickets use a separate `THEME_KEY` outside this capability.

## Example

```ts
const crypto = await app.crypto();
const ciphertext = await crypto.encrypt(value, "challenge.ticket-token");
const plain = await crypto.decrypt(ciphertext, "challenge.ticket-token");
const digest = await crypto.digest(value, {
  domain: "analytics-identity",
  purpose: "visitor",
});
const passwordHash = await crypto.hashPassword(password);
```

## Notes

For a domain digest, `purpose` is validated for format but is not part of the HMAC input. Include the purpose in the value when purposes need isolation. A missing domain key does not prevent the capability from opening, but a digest in that domain fails. Creating the capability requires a valid `APP_KEY` or `OPS_KEY`; individual operations still require their respective keys.

## Entry Points

- `packages/service/common/crypto/service.ts`: encryption, digests, signatures, and password hashing.
- `packages/service/common/crypto/capability.ts`: capability creation.
- `apps/sitenera/src/service/scope.ts`: key loading from the environment.
