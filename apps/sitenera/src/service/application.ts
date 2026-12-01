import { errorText, log } from "@platform/log/index.ts";
import "@service/app/background-modules.ts";
import "@service/app/cms.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime, type ServiceRuntime } from "@service/common/app/entry.ts";
import { openBackgroundRuntime, prepareJobPublisherTransport } from "@service/common/queue/service.ts";
import { shouldStartBackgroundLoop } from "@sitenera/service/background-loop.ts";
import type { ServiceHost } from "@platform/service/host.ts";
import { resolveServiceAppContext } from "@sitenera/service/scope.ts";

const application = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});

const serviceRuntimes = new WeakMap<object, Promise<ServiceRuntime>>();
const backgroundAutostarts = new WeakMap<object, { cancelled: boolean }>();

export function stopBackgroundAutostart(platform: object) {
  const autostart = backgroundAutostarts.get(platform);
  if (autostart) autostart.cancelled = true;
}

export function bootBackgroundProcess(host: ServiceHost) {
  const app = resolveServiceAppContext(host);
  if (shouldStartBackgroundLoop(app.platform)) {
    ensureBackgroundAutostart(app);
  } else if (app.platform.mode === "production" && app.platform.deployment !== "workers" && !app.configuration.ops) {
    void prepareJobPublisherTransport(app).catch(error => {
      log.warn({ module: "queue", feature: "publisher-startup", error: errorText(error) });
    });
  }
}

export function createServiceRuntime(host: ServiceHost) {
  const app = resolveServiceAppContext(host);
  if (shouldStartBackgroundLoop(app.platform)) {
    ensureBackgroundAutostart(app);
  }
  let runtime = serviceRuntimes.get(app);
  if (!runtime) {
    runtime = openServiceRuntime(application, app);
    serviceRuntimes.set(app, runtime);
  }
  return runtime;
}

function ensureBackgroundAutostart(app: Parameters<typeof openBackgroundRuntime>[0]) {
  if (backgroundAutostarts.has(app.platform)) return;
  const autostart = { cancelled: false };
  backgroundAutostarts.set(app.platform, autostart);
  void (async () => {
    let delayMs = 200;
    while (!autostart.cancelled) {
      try {
        await openBackgroundRuntime(app);
        return;
      } catch (error) {
        log.error({ module: "queue", feature: "autostart", error: errorText(error) });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          (timer as { unref?: () => void }).unref?.();
        });
        delayMs = Math.min(delayMs * 2, 30_000);
      }
    }
  })();
}
