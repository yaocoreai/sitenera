import "@sitenera/boot.ts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { closeDatabasesForProcessStop } from "@platform/database/process-lifetime.ts";
import { readOptionalListenPort, readProcessDeployment } from "@platform/environment/read.ts";
import { startBackgroundWorkerLoop } from "@sitenera/service/background.ts";
import { readProcessEnvironment } from "@platform/service/host.ts";
import { createServiceAppContext, readServiceMode } from "@sitenera/service/scope.ts";
import type { ServiceDeployment } from "@service/common/app/context.ts";
import { readEnvFile } from "../db/run.ts";
import { detailText, log } from "@platform/log/index.ts";
import { projectRootFrom } from "./root.ts";

function resolveWorkerDeployment(
  environment: Readonly<Record<string, unknown>>,
): Exclude<ServiceDeployment, "workers"> {
  return readProcessDeployment(environment);
}

async function readFallbackEnvFile(
  root: string,
  deployment: Exclude<ServiceDeployment, "workers">,
): Promise<Readonly<Record<string, string>>> {
  try {
    return readEnvFile(await readFile(resolve(root, `.env.${deployment}`), "utf8"));
  } catch {
    return {};
  }
}

try {
  const rawEnvironment = readProcessEnvironment();
  const deployment = resolveWorkerDeployment(rawEnvironment);
  const root = await projectRootFrom(import.meta.dirname);
  const fileEnvironment = await readFallbackEnvFile(root, deployment);
  const environment = Object.freeze({
    ...fileEnvironment,
    ...rawEnvironment,
    SERVICE_DEPLOYMENT: deployment,
    SERVICE_REMOTE_PROXY: "false",
    SERVICE_ROLE: "worker",
    QUEUE_CONSUMER_ENABLED: "true",
  });
  const mode = readServiceMode(environment);
  const app = createServiceAppContext({
    environment,
    deployment,
    mode,
  });
  const controller = await startBackgroundWorkerLoop(app, undefined, {
    keepAlive: true,
  });
  const healthPort = readOptionalListenPort(environment, "WORKER_HEALTH_PORT");
  if (healthPort !== undefined) {
    const { createServer } = await import("node:http");
    const server = createServer((request, response) => {
      if (request.url === "/health") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, role: controller.role }));
        return;
      }
      response.writeHead(404);
      response.end();
    });
    server.listen(healthPort, "0.0.0.0");
  }
  await controller.tick().catch((error: unknown) => {
    log.error({ module: "queue", feature: "tick", error });
  });
  log.info({
    module: "queue",
    feature: "worker",
    message: detailText({ deployment, mode, role: controller.role }),
  });
} catch (error) {
  log.error({ module: "queue", feature: "worker", error });
  await closeDatabasesForProcessStop().catch(() => undefined);
  process.exit(1);
}
