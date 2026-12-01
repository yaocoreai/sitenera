import { AsyncLocalStorage } from "node:async_hooks";

export type PublicationRecovery = () => (() => Promise<boolean>) | undefined;
type PublicationRead = { state: "unchecked" | "connected" | "bypassed"; recover?: PublicationRecovery };

const slot = Symbol.for("platform.cache.publicationRead");
const registry = globalThis as typeof globalThis & { [slot]?: AsyncLocalStorage<PublicationRead> };
const storage = registry[slot] ??= new AsyncLocalStorage<PublicationRead>();

export function withPublicationRead<T>(run: () => Promise<T>, recover?: PublicationRecovery) {
  return storage.run({ state: "unchecked", recover }, run);
}

export function publicationCacheBypassed() {
  return storage.getStore()?.state === "bypassed";
}

const connectionCodes = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EPIPE"]);
const connectionMessages = new Set([
  "Connection is closed.",
  "Redis connection ended before it became ready",
  "Stream isn't writeable and enableOfflineQueue options is false",
]);

function isConnectionError(error: unknown) {
  return error instanceof Error && (
    connectionMessages.has(error.message) ||
    error.name === "MaxRetriesPerRequestError" ||
    ("code" in error && typeof error.code === "string" && connectionCodes.has(error.code))
  );
}

export function readPublicationCache<T>(run: () => Promise<T>, miss: () => T): Promise<T> {
  const scope = storage.getStore();
  if (!scope || scope.state === "connected") return run();
  if (scope.state === "bypassed") return Promise.resolve(miss());
  const pendingRecovery = scope.recover?.();
  const accept = (value: T) => {
    if (scope.state === "bypassed") return miss();
    scope.state = "connected";
    return value;
  };
  const failed = (error: unknown) => {
    if (scope.state === "connected" || !isConnectionError(error)) throw error;
    scope.state = "bypassed";
    return miss();
  };
  return run().then(value => {
    if (scope.state === "bypassed") return miss();
    const recovery = scope.recover?.() ?? pendingRecovery;
    if (!recovery) return accept(value);
    return storage.exit(recovery).then(ready => {
      if (ready && scope.state !== "bypassed") return run().then(accept, failed);
      scope.state = "bypassed";
      return miss();
    });
  }, failed);
}
