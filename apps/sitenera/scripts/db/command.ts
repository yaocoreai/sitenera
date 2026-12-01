import { resolve } from "node:path";
import { stdin as input } from "node:process";
import { intro, log, outro } from "@clack/prompts";
import { documentVersionEpoch } from "@platform/cache/document-versions.ts";
import { openCache } from "@platform/cache/index.ts";
import { openDatabase } from "@platform/database/index.ts";
import { detailText, log as report } from "@platform/log/index.ts";
import { readDatabaseConfig } from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/client.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { ServiceDeployment } from "@service/common/app/context.ts";
import { applicationDatabaseSchema } from "../../../../database/schema.ts";
import { hasKvNamespaces } from "../cache/run.ts";
import {
  hasD1Databases,
  loadTargetEnv,
  maintenanceEnvironment,
  openCloudflareProxy,
  readCloudflareConfig,
  usesCloudflareProxy,
  withCloudflareApiToken,
} from "../maintenance/environment.ts";
import { Cancelled, completeMaintenanceArgs, confirmMaintenance } from "../maintenance/interact.ts";
import { endpointParts, parseMaintenanceArgs, type DbAction } from "../maintenance/plan.ts";
import { databaseStatus, doctorDatabase, migrateDatabase, seedDatabase } from "./run.ts";
import { upgradeDatabase } from "./upgrade.ts";
import { executeDatabaseFile } from "./execute.ts";
import { prepareBaseline, rebaseline, recordBaselineReference } from "./rebaseline.ts";

const root = resolve(import.meta.dirname, "../../../..");
let started = false;

try {
  await runDatabase(process.argv.slice(2));
} catch (error) {
  if (error instanceof Cancelled) {
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    if (started) log.error(message);
    else report.error({ module: "database", feature: "command", error });
    process.exitCode = 1;
  }
}

async function runDatabase(argv: readonly string[]) {
  if (argv[0] === "rebaseline-prepare") {
    if (argv.length !== 2 || !argv[1] || argv[1].startsWith("-")) {
      throw new Error("Usage: npm run db -- rebaseline-prepare <new-output-directory>");
    }
    const result = await prepareBaseline(root, resolve(argv[1]));
    report.info({ module: "database", feature: "rebaseline-prepare", message: detailText({ result }) });
    return;
  }
  const args = parseMaintenanceArgs(argv, "db");
  const interactive = input.isTTY === true;
  if (interactive) {
    intro("Database");
    started = true;
  }
  const completed = await completeMaintenanceArgs({ kind: "db", args, interactive });
  await confirmMaintenance({
    kind: "db",
    action: completed.action,
    endpoint: completed.endpoint,
    mode: completed.confirm,
    interactive,
  });
  const { place, target } = endpointParts(completed.endpoint);
  const fileEnv = await loadTargetEnv(root, target);
  const environment = maintenanceEnvironment(completed.endpoint, fileEnv);
  const deployment = deploymentForTarget(target);
  const action = completed.action as DbAction;
  if (usesCloudflareProxy(completed.endpoint)) {
    await runCloudflare(action, place, fileEnv.CLOUDFLARE_API_TOKEN, completed.endpoint, completed.key);
  } else {
    await runOpened(action, deployment, environment, completed.endpoint, completed.key);
  }
  if (interactive) outro("Done");
}

function deploymentForTarget(target: "standalone" | "container" | "cloudflare"): ServiceDeployment {
  if (target === "cloudflare") return "workers";
  return target;
}

async function runCloudflare(
  action: DbAction,
  place: "local" | "direct" | "remote",
  token: string | undefined,
  endpoint: string,
  file?: string,
) {
  const config = await readCloudflareConfig(root);
  if (!hasD1Databases(config)) throw new Error("D1 database is not configured");
  if (action === "upgrade" && !hasKvNamespaces(config)) throw new Error("SERVICE_CACHE binding is not configured");
  await withCloudflareApiToken(place === "direct" ? token : undefined, async () => {
    const proxy = await openCloudflareProxy(root, place);
    try {
      if (!proxy.env.DB) throw new Error("DB binding is not configured");
      const epoch = proxy.env.CLOUDFLARE_DOCUMENT_VERSION_EPOCH;
      if (action === "upgrade" && place === "direct" && documentVersionEpoch(epoch)) {
        throw new Error("Packed document versions require npm run migrate -- remote:cloudflare through the live Worker OPS bridge");
      }
      await runOpened(action, "workers", {
        DB: proxy.env.DB,
        SERVICE_CACHE: proxy.env.SERVICE_CACHE,
        CLOUDFLARE_DOCUMENT_VERSION_EPOCH: epoch,
        DOCUMENT_VERSION_PUBLICATION: proxy.env.DOCUMENT_VERSION_PUBLICATION,
      }, endpoint, file);
    } finally {
      await proxy.dispose();
    }
  });
}

async function runOpened(
  action: DbAction,
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
  endpoint: string,
  file?: string,
) {
  const opened = await openDatabase(deployment, environment);
  try {
    const needsDialect = action === "migrate" || action === "upgrade" || action.startsWith("rebaseline-");
    const database = needsDialect && isRemoteProxyEnabled(environment)
      ? await import("@platform/database/remote.ts").then(({ withRemoteDatabaseDialect }) =>
          withRemoteDatabaseDialect(opened.database, environment))
      : opened.database;
    const result = await runAction(action, database, deployment, environment, file);
    report.info({ module: "database", feature: action, message: detailText({ target: endpoint, result }) });
  } finally {
    await opened.database.close?.();
    await opened.databases.close();
  }
}

async function runAction(
  action: DbAction,
  database: Database,
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
  file?: string,
) {
  if (action === "migrate") return migrateDatabase(database, root);
  if (action === "upgrade") return upgradeDatabase(database, await openCache(deployment, environment), root);
  if (action === "seed") return seedDatabase(database, root);
  if (action === "status") return databaseStatus(database, root);
  if (action === "rebaseline-check" || action === "rebaseline-apply" || action === "rebaseline-reference") {
    if (!file) throw new Error("A baseline manifest file is required");
    return action === "rebaseline-reference"
      ? recordBaselineReference(database, root, file)
      : rebaseline(database, root, file, action === "rebaseline-apply");
  }
  if (action === "exec") {
    if (!file) throw new Error("Database command file is required");
    return executeDatabaseFile(database, file);
  }
  const driver = readDatabaseConfig(environment).driver;
  return doctorDatabase(
    database,
    root,
    applicationDatabaseSchema,
    deployment !== "workers" &&
      driver !== "postgres" &&
      driver !== "mysql" &&
      !isRemoteProxyEnabled(environment),
  );
}
