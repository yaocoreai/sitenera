import { resolve } from "node:path";
import { stdin as input } from "node:process";
import { intro, log, outro } from "@clack/prompts";
import { openCache } from "@platform/cache/index.ts";
import { openDatabase } from "@platform/database/index.ts";
import { readPublicStorageBase } from "@platform/environment/read.ts";
import { detailText, log as report } from "@platform/log/index.ts";
import type { ServiceDeployment, ServiceMode } from "@service/common/app/context.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { deploymentForSuiteTarget, probeRemoteBridge, resolveOpsPublicStorageBase } from "../dev/suite.ts";
import { hasKvNamespaces } from "../cache/run.ts";
import {
  hasD1Databases,
  loadTargetEnv,
  openCloudflareProxy,
  readCloudflareConfig,
  usesCloudflareProxy,
  withCloudflareApiToken,
} from "../maintenance/environment.ts";
import { Cancelled, completeMaintenanceArgs, confirmMaintenance } from "../maintenance/interact.ts";
import { endpointParts, parseMaintenanceArgs } from "../maintenance/plan.ts";
import { warmEndpointEnvironment } from "./environment.ts";
import { warmServiceMode } from "./requests.ts";
import { warmPublicPayload } from "./run.ts";
import { parseSiteWarmArgs, warmSite } from "./site.ts";

const root = resolve(import.meta.dirname, "../../../..");
let started = false;

try {
  await runWarm(process.argv.slice(2));
} catch (error) {
  if (error instanceof Cancelled) {
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    if (started) log.error(message);
    else report.error({ module: "warm", feature: "command", error });
    process.exitCode = 1;
  }
}

async function runWarm(argv: readonly string[]) {
  if (/^https?:\/\//i.test(argv[0] ?? "")) {
    const result = await warmSite(parseSiteWarmArgs(argv), console.log);
    console.log(JSON.stringify(result));
    if (result.failed || !result.visited) process.exitCode = 1;
    return;
  }
  const args = parseMaintenanceArgs(argv, "warm");
  const interactive = input.isTTY === true;
  if (interactive) {
    intro("Warm");
    started = true;
  }
  const completed = await completeMaintenanceArgs({ kind: "warm", args, interactive });
  await confirmMaintenance({
    kind: "warm",
    endpoint: completed.endpoint,
    mode: completed.confirm,
    interactive,
  });
  const { place, target } = endpointParts(completed.endpoint);
  const fileEnv = await loadTargetEnv(root, target);
  const environment = warmEndpointEnvironment(completed.endpoint, fileEnv, process.env);
  const deployment = deploymentForSuiteTarget(target);
  const mode = warmServiceMode(place, target, environment);
  const publicStorageBase = place === "remote"
    ? await resolveOpsPublicStorageBase(root, target, environment.REMOTE_SERVICE_ORIGIN, await probeRemoteBridge(environment))
    : readPublicStorageBase(environment, deployment);
  const result = usesCloudflareProxy(completed.endpoint)
    ? await runCloudflare(place, fileEnv.CLOUDFLARE_API_TOKEN, mode, publicStorageBase)
    : await warmOpened(deployment, environment, mode, publicStorageBase);
  report.info({
    module: "warm",
    feature: "payload",
    message: detailText({ target: completed.endpoint, mode, result }),
  });
  if (interactive) outro("Done");
}

async function runCloudflare(
  place: "local" | "direct" | "remote",
  token: string | undefined,
  mode: ServiceMode,
  publicStorageBase: string | undefined,
) {
  const config = await readCloudflareConfig(root);
  if (!hasD1Databases(config)) throw new Error("D1 database is not configured");
  if (!hasKvNamespaces(config)) throw new Error("SERVICE_CACHE binding is not configured");
  return withCloudflareApiToken(place === "direct" ? token : undefined, async () => {
    const proxy = await openCloudflareProxy(root, place);
    try {
      if (!proxy.env.DB) throw new Error("DB binding is not configured");
      return await warmOpened("workers", { DB: proxy.env.DB, SERVICE_CACHE: proxy.env.SERVICE_CACHE }, mode, publicStorageBase);
    } finally {
      await proxy.dispose();
    }
  });
}

async function warmOpened(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
  mode: ServiceMode,
  publicStorageBase: string | undefined,
) {
  const opened = await openDatabase(deployment, environment);
  try {
    const cache = await openCache(deployment, environment);
    return await warmPublicPayload({
      database: opened.database,
      cache,
      translation: createTranslationService({ database: opened.database, cache }),
      mode,
      ...(publicStorageBase ? { publicStorageBase } : {}),
      onProgress(progress) {
        report.info({
          module: "warm",
          feature: "payload",
          message: detailText({
            phase: progress.phase,
            progress: `${progress.index}/${progress.total}`,
            ...(progress.host ? { host: progress.host } : {}),
            ...(progress.path ? { path: progress.path } : {}),
          }),
        });
      },
    });
  } finally {
    await opened.database.close?.();
    await opened.databases.close();
  }
}
