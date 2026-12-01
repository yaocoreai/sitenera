import type { BaseAppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { BackgroundCapabilityName, BackgroundCapabilitySource } from "./access.ts";
import { createStaticBackgroundCatalog } from "./catalog.ts";
import { loadBackgroundDefinitions } from "./definitions.ts";
import { registeredBackgroundCatalog } from "./registration.ts";
import { openBackgroundTransport } from "./transport-runtime.ts";
import { createBackgroundRuntime, type BackgroundRuntime } from "./runtime.ts";

export type BackgroundHost = BaseAppContext & {
  database(): Promise<Database>;
} & Partial<Record<Exclude<BackgroundCapabilityName, "serviceConfiguration" | "themeKey">, () => Promise<unknown>>>;

const opening = new WeakMap<object, Promise<BackgroundRuntime>>();

type BackgroundLoopHooks = {
  shouldStart(platform: BackgroundHost["platform"]): boolean;
  start(app: BackgroundHost, runtime: BackgroundRuntime): Promise<void>;
};

let backgroundLoop: BackgroundLoopHooks | undefined;

export function registerBackgroundLoop(hooks: BackgroundLoopHooks) {
  backgroundLoop = hooks;
}

export function openBackgroundRuntime(app: BackgroundHost): Promise<BackgroundRuntime> {
  const existing = opening.get(app.platform);
  if (existing) return existing;
  const created = start(app);
  opening.set(app.platform, created);
  void created.catch(() => {
    if (opening.get(app.platform) === created) opening.delete(app.platform);
  });
  return created;
}

async function start(app: BackgroundHost): Promise<BackgroundRuntime> {
  const registered = registeredBackgroundCatalog();
  const catalog = createStaticBackgroundCatalog(
    await loadBackgroundDefinitions({
      queues: registered.queues,
      modules: registered.modules,
      verifyHandlers: false,
    }),
  );
  const transport = await openBackgroundTransport(app);
  let runtime!: BackgroundRuntime;
  const capabilities: BackgroundCapabilitySource = {
    async get(name) {
      if (name === "serviceConfiguration") return app.configuration;
      if (name === "themeKey") return app.secrets.themeKey;
      if (name === "queue" || name === "event" || name === "schedule") {
        if (runtime) return runtime[name];
        const opened = await openBackgroundRuntime(app);
        return opened[name];
      }
      const method = app[name];
      if (typeof method !== "function") throw new TypeError(`Unknown capability: ${name}`);
      return method.call(app);
    },
  };
  const baseRuntime = createBackgroundRuntime({
    database: () => app.database(),
    transport,
    catalog,
    capabilities,
  });
  let closed = false;
  const lifecycle = {
    async close() {
      if (closed) return;
      closed = true;
      opening.delete(app.platform);
      await baseRuntime.close();
    },
  };
  if (app.platform.deployment !== "workers") {
    const { retainProcessDatabase } = await import(
      "@platform/database/process-lifetime.ts"
    );
    retainProcessDatabase(lifecycle, { beforeDatabases: true });
  }
  runtime = Object.freeze({
    ...baseRuntime,
    close: () => lifecycle.close(),
  });
  try {
    if (backgroundLoop?.shouldStart(app.platform)) {
      await backgroundLoop.start(app, runtime);
    }
    return runtime;
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
}
