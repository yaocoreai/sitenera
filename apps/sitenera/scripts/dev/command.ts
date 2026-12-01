import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { detailText, log } from "@platform/log/index.ts";
import { replaceDevSuite } from "./restart.ts";
import {
  bootstrapLocalDatabase,
  buildSuitePlan,
  installSuiteSupervisor,
  loadSuiteEnvFile,
  probeRemoteBridge,
  resolveOpsPublicStorageBase,
  SUITE_MODES,
  SUITE_TARGETS,
  type SuiteMode,
  type SuiteTarget,
} from "./suite.ts";

const root = resolve(import.meta.dirname, "../../../..");

try {
  const mode = readArg(
    process.argv[2],
    SUITE_MODES,
    "Suite mode must be dev or ops",
  );
  const target = readArg(
    process.argv[3],
    SUITE_TARGETS,
    "Suite target must be standalone, container, or cloudflare",
  );
  await runSuite(mode, target);
} catch (error) {
  log.error({ module: "dev", feature: "command", error });
  process.exit(1);
}

async function runSuite(mode: SuiteMode, target: SuiteTarget) {
  const fileEnv = await loadSuiteEnvFile(root, mode, target);
  const plan = buildSuitePlan({
    mode,
    target,
    fileEnv,
    processEnv: process.env,
  });

  const children: ChildProcess[] = [];
  let shuttingDown = false;
  const requestStop = installSuiteSupervisor(children, {
    onStop() {
      shuttingDown = true;
    },
  });
  const shutdown = (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    requestStop(exitCode);
  };

  if (plan.mode === "dev") await replaceDevSuite(root, () => shutdown(0));

  if (plan.mode === "ops") {
    const ping = await probeRemoteBridge(plan.env);
    const publicBase = await resolveOpsPublicStorageBase(root, target, plan.env.REMOTE_SERVICE_ORIGIN, ping);
    for (const child of plan.processes) child.env.OPS_PUBLIC_STORAGE_BASE = publicBase ?? "";
    log.info({
      module: "dev",
      feature: "bridge",
      message: detailText({
        target: plan.target,
        remoteOrigin: plan.remoteOrigin,
        remoteDeployment: ping.deployment,
        appName: ping.appName,
        databases: ping.databases,
      }),
    });
  } else {
    const dbStatus = await bootstrapLocalDatabase(root, plan);
    log.info({
      module: "dev",
      feature: "sandbox",
      message: detailText({
        target: plan.target,
        databaseBootstrapped: dbStatus.migrated,
        services: plan.processes.map((process) => process.name),
      }),
    });
  }

  for (const spec of plan.processes) {
    const child = spawn(spec.command, spec.args, {
      cwd: root,
      env: spec.env,
      stdio: "inherit",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    children.push(child);
    child.on("exit", (code, signal) => {
      if (shuttingDown) return;
      const exitCode = code ?? (signal ? 1 : 0);
      if (exitCode !== 0) {
        log.error({
          module: "dev",
          feature: "supervisor",
          message: detailText({ service: spec.name, code: exitCode, signal: signal ?? null }),
        });
      }
      shutdown(exitCode);
    });
  }
}

function readArg<const TAllowed extends readonly string[]>(
  value: string | undefined,
  allowed: TAllowed,
  message: string,
): TAllowed[number] {
  if (!value || !(allowed as readonly string[]).includes(value)) {
    throw new Error(message);
  }
  return value;
}
