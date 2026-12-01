import type { Cache } from "@platform/cache/contracts.ts";
import type { CryptoService } from "../crypto/contracts.ts";
import {
  authAccessMaxAgeSeconds,
  authAccessPurpose,
  authSessionPurpose,
  authVariablesLimit,
  type AuthPrincipal,
  type AuthUser,
  type AuthVariables,
} from "./policy.ts";
import type { AuthSessionDraft, AuthSessionRecord } from "./realm.ts";
import { authAccessExpiry, authExpiry, authNow } from "./time.ts";
import { createAccessToken, createSessionId } from "./token.ts";

const variablesLimit = authVariablesLimit;

export type AuthAccessDraft = Readonly<{
  accessToken: string;
  accessHash: string;
  accessExpiresAt: string;
  now: string;
}>;

export type AuthService = Readonly<{
  digestRefresh(token: string): Promise<string>;
  prepareSession(token: string, variables?: AuthVariables): Promise<AuthSessionDraft>;
  principal(audience: string, session: AuthSessionRecord, user: AuthUser | null): AuthPrincipal | null;
  prepareAccess(): Promise<AuthAccessDraft>;
  rememberAccess(
    audience: string,
    accessHash: string,
    principal: AuthPrincipal,
    ttlSeconds?: number,
  ): Promise<void>;
  readAccess(audience: string, accessToken: string): Promise<AuthPrincipal | null>;
  forgetAccess(audience: string, hashes: readonly string[]): Promise<void>;
}>;

export function createAuthService(input: {
  crypto: CryptoService;
  cache: Cache;
}): AuthService {
  return Object.freeze({
    digestRefresh(token) {
      return input.crypto.digest(token, authSessionPurpose);
    },
    async prepareSession(token, variables) {
      const now = authNow();
      return {
        sessionId: createSessionId(),
        tokenHash: await input.crypto.digest(token, authSessionPurpose),
        expiresAt: authExpiry(now),
        now,
        variables: encodeVariables(variables),
      };
    },
    principal(audience, session, user) {
      return principal(audience, session, user);
    },
    prepareAccess() {
      const now = authNow();
      const accessToken = createAccessToken();
      return input.crypto.digest(accessToken, authAccessPurpose).then((accessHash) => ({
        accessToken,
        accessHash,
        accessExpiresAt: authAccessExpiry(now),
        now,
      }));
    },
    async rememberAccess(audience, accessHash, principal, ttlSeconds) {
      const ttl = ttlSeconds ?? authAccessMaxAgeSeconds;
      if (!Number.isSafeInteger(ttl) || ttl <= 0) return;
      await input.cache.put(accessCacheKey(useAudience(audience), accessHash), JSON.stringify(principal), {
        expirationTtl: ttl,
      });
    },
    readAccess(audience, accessToken) {
      return readAccess(input, audience, accessToken);
    },
    async forgetAccess(audience, hashes) {
      const current = useAudience(audience);
      for (const hash of hashes) {
        if (hash) await forgetHash(input.cache, current, hash);
      }
    },
  });
}

async function readAccess(
  input: { crypto: CryptoService; cache: Cache },
  audience: string,
  accessToken: string,
): Promise<AuthPrincipal | null> {
  const current = useAudience(audience);
  const hash = await input.crypto.digest(accessToken, authAccessPurpose);
  const stored = await input.cache.get(accessCacheKey(current, hash));
  if (!stored) return null;
  return decodePrincipal(current, stored);
}

function principal(audience: string, session: AuthSessionRecord, user: AuthUser | null): AuthPrincipal | null {
  const current = useAudience(audience);
  if (!user || session.revokedAt || session.expiresAt <= authNow()) return null;
  return {
    audience: current,
    sessionId: session.id,
    accountId: session.accountId,
    expiresAt: session.expiresAt,
    user,
    variables: decodeVariables(session.variables),
  };
}

function accessCacheKey(audience: string, hash: string) {
  return `auth.${audience}.access.${hash}`;
}

function useAudience(audience: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(audience)) throw new TypeError("Invalid auth audience");
  return audience;
}

async function forgetHash(cache: Cache, audience: string, hash: string) {
  try {
    await cache.delete(accessCacheKey(audience, hash));
  } catch {
  }
}

function decodePrincipal(audience: string, value: string): AuthPrincipal | null {
  try {
    const parsed = JSON.parse(value) as AuthPrincipal;
    if (!parsed || parsed.audience !== audience) return null;
    if (typeof parsed.sessionId !== "string" || typeof parsed.accountId !== "string") return null;
    if (typeof parsed.expiresAt !== "string" || parsed.expiresAt <= authNow()) return null;
    if (!parsed.user || typeof parsed.user !== "object") return null;
    return {
      audience,
      sessionId: parsed.sessionId,
      accountId: parsed.accountId,
      expiresAt: parsed.expiresAt,
      user: parsed.user,
      variables: decodeVariables(JSON.stringify(parsed.variables ?? {})),
    };
  } catch {
    return null;
  }
}

function encodeVariables(value: AuthVariables | undefined) {
  if (!value) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Session variables must be a plain object");
  }
  const encoded = JSON.stringify(value);
  if (encoded === "{}") return null;
  if (encoded.length > variablesLimit) throw new TypeError("Session variables are too large");
  return encoded;
}

export function readAuthVariables(value: string | null): AuthVariables {
  return decodeVariables(value);
}

function decodeVariables(value: string | null): AuthVariables {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as AuthVariables;
  } catch {
    return {};
  }
}
