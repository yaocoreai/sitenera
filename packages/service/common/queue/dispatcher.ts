import type {
  BackgroundCapabilityAccess,
  BackgroundCapabilityName,
  BackgroundCapabilitySource,
} from "./access.ts";
import { BackgroundInterruptionError } from "./error.ts";
import {
  backgroundIdentityKey,
  type BackgroundHandlerIdentity,
  type BackgroundHandlerModule,
} from "./handler.ts";

export type BackgroundExecutionLog = Readonly<{
  identity: string;
  executionId: string;
  requestId?: string;
  attempt?: number;
  status: "completed" | "failed";
  durationMs: number;
  error?: string;
}>;

export function createBackgroundDispatcher(input: Readonly<{
  capabilities: BackgroundCapabilitySource;
  resolveHandler(identity: BackgroundHandlerIdentity): Promise<(() => Promise<BackgroundHandlerModule<any, any>>) | undefined>;
  log?: (entry: BackgroundExecutionLog) => void;
}>) {
  const handlers = new Map<string, (payload: unknown, context: never) => Promise<void>>();
  const pending = new Map<string, Promise<(payload: unknown, context: never) => Promise<void>>>();
  const directSuccessCounts = new Map<string, number>();
  const creating = new Set<string>();
  const resolve = (identity: BackgroundHandlerIdentity) => {
    const key = backgroundIdentityKey(identity);
    if (creating.has(key))
      throw new Error(`Background Handler re-entered during initialization: ${key}`);
    const loaded = handlers.get(key);
    if (loaded) return Promise.resolve(loaded);
    const existing = pending.get(key);
    if (existing) return existing;
    const loading = input.resolveHandler(identity).then((loader) => {
      if (!loader) throw new Error(`Unknown Background Handler: ${key}`);
      return loader();
    })
      .then(async (module: BackgroundHandlerModule) => {
        if (backgroundIdentityKey(module.identity) !== key)
          throw new Error(`Background Handler identity mismatch: expected ${key}`);
        const resolved = new Map<string, unknown>();
        for (const capability of module.required) {
          resolved.set(String(capability), await input.capabilities.get(capability));
        }
        const capabilities: BackgroundCapabilityAccess = Object.freeze({
          get(capability: BackgroundCapabilityName) {
            if (!module.required.includes(capability))
              throw new TypeError(`Background Handler dependency is not declared: ${key} -> ${String(capability)}`);
            return resolved.get(String(capability));
          },
        });
        creating.add(key);
        try {
          const handler = await module.create(capabilities) as (payload: unknown, context: never) => Promise<void>;
          handlers.set(key, handler);
          return handler;
        } finally {
          creating.delete(key);
        }
      })
      .finally(() => pending.delete(key));
    pending.set(key, loading);
    return loading;
  };
  return Object.freeze({
    async dispatch<TContext extends Readonly<{
      executionId: string;
      requestId?: string;
      attempt?: number;
      signal: AbortSignal;
    }>>(
      identity: BackgroundHandlerIdentity,
      payload: unknown,
      context: TContext,
      delivery?: "direct" | "persistent",
    ) {
      if (context.signal.aborted)
        throw new BackgroundInterruptionError(undefined, { cause: context.signal.reason });
      const key = backgroundIdentityKey(identity);
      const startedAt = performance.now();
      const execution = {
        identity: key,
        executionId: context.executionId,
        requestId: context.requestId,
        attempt: context.attempt,
      };
      try {
        await (await resolve(identity))(payload, context as never);
        if (context.signal.aborted)
          throw new BackgroundInterruptionError(undefined, {
            cause: context.signal.reason,
          });
        if (delivery === "direct") {
          const count = directSuccessCounts.get(key) ?? 0;
          directSuccessCounts.set(key, (count + 1) % 100);
          if (count !== 0) return;
        }
        input.log?.({ ...execution, status: "completed", durationMs: duration(startedAt) });
      } catch (error) {
        input.log?.({ ...execution, status: "failed", durationMs: duration(startedAt), error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    },
  });
}

function duration(startedAt: number) {
  return Math.round((performance.now() - startedAt) * 100) / 100;
}
