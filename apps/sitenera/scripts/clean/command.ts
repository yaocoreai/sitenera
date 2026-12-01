import { resolve } from "node:path";
import { stdin as input } from "node:process";
import { intro, log, outro } from "@clack/prompts";
import type { ServiceDeployment } from "@service/common/app/context.ts";
import { detailText, log as report } from "@platform/log/index.ts";
import { hasKvNamespaces, runCacheCommand } from "../cache/run.ts";
import { cleanLocalRuntime } from "./local.ts";
import {
  loadTargetEnv,
  maintenanceEnvironment,
  openCloudflareProxy,
  readCloudflareConfig,
  usesCloudflareProxy,
  withCloudflareApiToken,
} from "../maintenance/environment.ts";
import { Cancelled, completeMaintenanceArgs, confirmMaintenance } from "../maintenance/interact.ts";
import { endpointParts, parseMaintenanceArgs, type MaintenanceEndpoint } from "../maintenance/plan.ts";

const root = resolve(import.meta.dirname, "../../../..");
let started = false;

try {
  await runClean(process.argv.slice(2));
} catch (error) {
  if (error instanceof Cancelled) {
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    if (started) log.error(message);
    else report.error({ module: "clean", feature: "command", error });
    process.exitCode = 1;
  }
}

async function runClean(argv: readonly string[]) {
  const args = parseMaintenanceArgs(argv, "clean");
  const interactive = input.isTTY === true;
  if (interactive) {
    intro("Clean");
    started = true;
  }
  const completed = await completeMaintenanceArgs({ kind: "clean", args, interactive });
  await confirmMaintenance({
    kind: "clean",
    endpoint: completed.endpoint,
    mode: completed.confirm,
    interactive,
  });
  const result = completed.endpoint === "local:standalone"
    ? await cleanLocalRuntime(root)
    : await clearEndpointCache(completed.endpoint);
  report.info({
    module: "clean",
    feature: completed.endpoint === "local:standalone" ? "sandbox" : "cache",
    message: detailText({ target: completed.endpoint, result }),
  });
  if (interactive) outro("Done");
}

async function clearEndpointCache(endpoint: MaintenanceEndpoint) {
  const { place, target } = endpointParts(endpoint);
  const fileEnv = await loadTargetEnv(root, target);
  const environment = maintenanceEnvironment(endpoint, fileEnv);
  const deployment = deploymentForTarget(target);
  if (usesCloudflareProxy(endpoint)) {
    const config = await readCloudflareConfig(root);
    if (!hasKvNamespaces(config)) throw new Error("SERVICE_CACHE binding is not configured");
    return withCloudflareApiToken(place === "direct" ? fileEnv.CLOUDFLARE_API_TOKEN : undefined, async () => {
      const proxy = await openCloudflareProxy(root, place);
      try {
        return await runCacheCommand({
          action: "clear",
          deployment: "workers",
          environment: proxy.env,
        });
      } finally {
        await proxy.dispose();
      }
    });
  }
  return runCacheCommand({ action: "clear", deployment, environment });
}

function deploymentForTarget(target: "standalone" | "container" | "cloudflare"): ServiceDeployment {
  if (target === "cloudflare") return "workers";
  return target;
}
