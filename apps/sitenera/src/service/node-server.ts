import "@sitenera/boot.ts";
import { bootBackgroundProcess, createServiceRuntime } from "@sitenera/service/application.ts";
import { claimNodeBackgroundLoop } from "@sitenera/service/background-loop.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { registerNodePublicationRecovery, registerNodeServiceRuntime } from "@platform/service/runtime-port.ts";
import { claimStandaloneMemoryQueue } from "@platform/queue/index.ts";
import { prepareRedisCacheConnection } from "@platform/cache/redis.ts";
import { prepareNodePublicationRecovery } from "./publication-recovery.ts";
import { registerNodeStaticDocumentStore } from "./node-static-document-runtime.ts";
import { openNodeStaticDocumentStore } from "./node-static-document-store.ts";
import { configureNodeDocumentAdmission } from "./node-document-admission.ts";

const host = readServiceHost(undefined);
configureNodeDocumentAdmission(host.environment.CMS_NODE_RENDER_CONCURRENCY, host.environment.CMS_NODE_RENDER_QUEUE_SIZE);
registerNodeServiceRuntime(createServiceRuntime);
registerNodePublicationRecovery(prepareNodePublicationRecovery);
registerNodeStaticDocumentStore(openNodeStaticDocumentStore);
claimNodeBackgroundLoop();
if (host.deployment === "standalone") {
  claimStandaloneMemoryQueue();
}
const openServer = () => import("./entry.mjs" as string);
if (host.environment.CMS_STATIC_DOCUMENT_URLS) await openServer();
await bootBackgroundProcess(host);
void prepareRedisCacheConnection(host.environment).catch(() => undefined);
if (!host.environment.CMS_STATIC_DOCUMENT_URLS) await openServer();
