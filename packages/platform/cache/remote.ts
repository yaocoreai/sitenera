import { callRemoteJson, packCapabilityCall } from "@platform/remote/client.ts";
import {
  assertCacheKey,
  assertExpirationTtl,
  type Cache,
} from "@platform/cache/contracts.ts";

export function openRemoteCache(
  environment: Readonly<Record<string, unknown>>,
): Cache {
  return {
    async get(key: string): Promise<string | null> {
      const normalized = assertCacheKey(key);
      return callRemoteJson<string | null>(
        environment,
        packCapabilityCall("cache", "get", [normalized]),
      );
    },
    async getMany(keys) {
      if (keys.length === 0) return [];
      const normalized = keys.map((key) => assertCacheKey(key));
      const values = await callRemoteJson<unknown>(
        environment,
        packCapabilityCall("cache", "getMany", [normalized]),
      );
      if (!Array.isArray(values) || values.length !== normalized.length || values.some((value) => value !== null && typeof value !== "string")) {
        throw new Error("Invalid cache values");
      }
      return values;
    },
    async put(
      key: string,
      value: string,
      options?: Readonly<{ expirationTtl?: number }>,
    ): Promise<void> {
      const normalized = assertCacheKey(key);
      const expirationTtl = assertExpirationTtl(options?.expirationTtl);
      await callRemoteJson(
        environment,
        packCapabilityCall(
          "cache",
          "put",
          expirationTtl !== undefined
            ? [normalized, value, { expirationTtl }]
            : [normalized, value],
        ),
      );
    },
    async delete(key: string): Promise<void> {
      const normalized = assertCacheKey(key);
      await callRemoteJson(environment, packCapabilityCall("cache", "delete", [normalized]));
    },
    async list() {
      const keys = await callRemoteJson<unknown>(environment, packCapabilityCall("cache", "list"));
      if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) {
        throw new Error("Invalid cache list");
      }
      return keys;
    },
  };
}

export async function clearRemoteCache(
  environment: Readonly<Record<string, unknown>>,
): Promise<{ removed: number }> {
  const keys = await callRemoteJson<unknown>(environment, packCapabilityCall("cache", "list"));
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) {
    throw new Error("Invalid cache list");
  }
  for (const key of keys) {
    await callRemoteJson(environment, packCapabilityCall("cache", "delete", [key]));
  }
  return { removed: keys.length };
}
