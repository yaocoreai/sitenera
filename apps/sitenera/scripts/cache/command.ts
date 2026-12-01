import { resolve } from "node:path";
import { stdin as input } from "node:process";
import { intro, log, outro } from "@clack/prompts";
import type { ServiceDeployment } from "@service/common/app/context.ts";
import { detailText, log as report } from "@platform/log/index.ts";
import { hasKvNamespaces, runCacheCommand } from "./run.ts";
import {
  loadTargetEnv,
  maintenanceEnvironment,
  openCloudflareProxy,
  readCloudflareConfig,
  usesCloudflareProxy,
  withCloudflareApiToken,
} from "../maintenance/environment.ts";
import { Cancelled, completeMaintenanceArgs, confirmMaintenance } from "../maintenance/interact.ts";
import { endpointParts, parseMaintenanceArgs, type CacheAction } from "../maintenance/plan.ts";

const root = resolve(import.meta.dirname, "../../../..");
let started = false;

try {
  await runCache(process.argv.slice(2));
} catch (error) {
  if (error instanceof Cancelled) {
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    if (started) log.error(message);
    else report.error({ module: "cache", feature: "command", error });
    process.exitCode = 1;
  }
}

async function runCache(argv: readonly string[]) {
  const args = parseMaintenanceArgs(argv, "cache");
  const interactive = input.isTTY === true;
  if (interactive) {
    intro("Cache");
    started = true;
  }
  const completed = await completeMaintenanceArgs({ kind: "cache", args, interactive });
  await confirmMaintenance({
    kind: "cache",
    action: completed.action,
    endpoint: completed.endpoint,
    mode: completed.confirm,
    interactive,
  });
  const { place, target } = endpointParts(completed.endpoint);
  const fileEnv = await loadTargetEnv(root, target);
  const environment = maintenanceEnvironment(completed.endpoint, fileEnv);
  const deployment = deploymentForTarget(target);
  const action = completed.action as CacheAction;
  const key = completed.key;
  const result = usesCloudflareProxy(completed.endpoint)
    ? await runCloudflare(action, place, fileEnv.CLOUDFLARE_API_TOKEN, key)
    : await runCacheCommand({
      action,
      deployment,
      environment,
      ...(key ? { key } : {}),
    });
  report.info({
    module: "cache",
    feature: action,
    message: detailText({ target: completed.endpoint, result }),
  });
  if (interactive) outro("Done");
}

function deploymentForTarget(target: "standalone" | "container" | "cloudflare"): ServiceDeployment {
  if (target === "cloudflare") return "workers";
  return target;
}

async function runCloudflare(
  action: CacheAction,
  place: "local" | "direct" | "remote",
  token: string | undefined,
  key: string | undefined,
) {
  const config = await readCloudflareConfig(root);
  if (!hasKvNamespaces(config)) throw new Error("SERVICE_CACHE binding is not configured");
  return withCloudflareApiToken(place === "direct" ? token : undefined, async () => {
    const proxy = await openCloudflareProxy(root, place);
    try {
      return await runCacheCommand({
        action,
        deployment: "workers",
        environment: proxy.env,
        ...(key ? { key } : {}),
      });
    } finally {
      await proxy.dispose();
    }
  });
}
