import themeManifest from "@theme/manifest.ts";
import { registerThemeManifest } from "@platform/theme/manifest-registry.ts";
import { registerServiceAppContext } from "@platform/service/context-port.ts";
import { registerServiceRuntime } from "@platform/service/runtime-port.ts";
import { registerBridgeSigner } from "@platform/remote/outbound.ts";
import { createCrypto } from "@service/common/crypto/capability.ts";
import { resolveServiceAppContext } from "@sitenera/service/scope.ts";
import { createServiceRuntime } from "@sitenera/service/application.ts";
import { shouldStartBackgroundLoop } from "@sitenera/service/background-loop.ts";
import { registerBackgroundLoop } from "@service/common/queue/open.ts";

registerThemeManifest(themeManifest);
registerServiceAppContext((host) => resolveServiceAppContext(host));
registerServiceRuntime((host) => createServiceRuntime(host));
registerBridgeSigner((opsKey) => createCrypto({ secrets: { opsKey } }));
registerBackgroundLoop({
  shouldStart: shouldStartBackgroundLoop,
  start: (app, runtime) => import("@sitenera/service/background.ts").then((module) => module.startBackgroundWorkerLoop(app, runtime).then(() => undefined)),
});
