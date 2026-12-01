import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { openDatabase } from "@platform/database/index.ts";
import { readCommaSeparated, readNodeStorageDriver, readPublicStorageBase } from "@platform/environment/read.ts";
import {
  callRemoteJson,
  resolveRemoteBridgeConfig,
} from "@platform/remote/client.ts";
import type { BridgePingResult } from "@platform/remote/protocol.ts";
import type { ServiceDeployment } from "@service/common/app/context.ts";
import { migrateDatabase, readEnvFile, seedDatabase } from "../db/run.ts";
import { hasD1Databases, openCloudflareProxy, readCloudflareConfig, readCloudflareDevServiceOrigins } from "../maintenance/cloudflare.ts";

export const SUITE_MODES = ["dev", "ops"] as const;
export const SUITE_TARGETS = ["standalone", "container", "cloudflare"] as const;

export type SuiteMode = (typeof SUITE_MODES)[number];
export type SuiteTarget = (typeof SUITE_TARGETS)[number];

export type SuiteProcessSpec = {
  name: "s3" | "web" | "admin";
  command: string;
  args: string[];
  env: Record<string, string>;
};

export type SuitePlan = {
  mode: SuiteMode;
  target: SuiteTarget;
  deployment: ServiceDeployment;
  env: Record<string, string>;
  remoteOrigin?: string;
  processes: SuiteProcessSpec[];
};

export function deploymentForSuiteTarget(target: SuiteTarget): ServiceDeployment {
  if (target === "cloudflare") return "workers";
  return target;
}

function buildWebProcess(target: SuiteTarget, env: Record<string, string>): SuiteProcessSpec {
  const webEnv = { ...env };
  delete webEnv.CODEX_THREAD_ID;
  return {
    name: "web",
    command: process.execPath,
    args: ["node_modules/astro/bin/astro.mjs", "dev", "--root", "apps/sitenera", "--mode", target],
    env: webEnv,
  };
}

export function buildSuitePlan(input: {
  mode: SuiteMode;
  target: SuiteTarget;
  fileEnv: Readonly<Record<string, string>>;
  processEnv?: Readonly<Record<string, string | undefined>>;
}): SuitePlan {
  const deployment = deploymentForSuiteTarget(input.target);
  const merged = mergeEnv(input.fileEnv, input.processEnv ?? {});

  if (input.mode === "ops") {
    const config = resolveRemoteBridgeConfig(merged);
    assertOpsBridgeOrigin(config.origin);
    const env: Record<string, string> = {
      ...merged,
      NODE_ENV: "development",
      SERVICE_DEPLOYMENT: deployment,
      SERVICE_REMOTE_PROXY: "true",
      REMOTE_SERVICE_ORIGIN: config.origin,
      SERVICE_ROLE: "web",
      QUEUE_CONSUMER_ENABLED: "false",
      SERVICE_ORIGINS: opsServiceOrigins(merged.SERVICE_ORIGINS),
      PORT: "3000",
    };
    const processes: SuiteProcessSpec[] = [
      buildWebProcess(input.target, env),
      {
        name: "admin",
        command: process.execPath,
        args: ["apps/admin/scripts/dev.mjs", input.target],
        env: {
          ...env,
          PORT: "3001",
          SERVICE_ORIGINS: "http://localhost:3000",
        },
      },
    ];
    return {
      mode: "ops",
      target: input.target,
      deployment,
      env,
      remoteOrigin: config.origin,
      processes,
    };
  }

  const env: Record<string, string> = {
    ...merged,
    NODE_ENV: "development",
    SERVICE_DEPLOYMENT: deployment,
    SERVICE_REMOTE_PROXY: "false",
    SERVICE_ROLE: "all",
    QUEUE_CONSUMER_ENABLED: "true",
    SERVICE_ORIGINS: serviceOrigins(merged.SERVICE_ORIGINS),
    PORT: "3000",
  };
  env.REMOTE_SERVICE_ORIGIN = "";

  if (input.target === "standalone") {
    for (const key of Object.keys(env)) {
      if (key.startsWith("DATABASE_")) env[key] = "";
    }
    env.CACHE_REDIS_URL = "";
    env.COORDINATION_REDIS_URL = "";
    env.QUEUE_REDIS_URL = "";
  }

  if (input.target === "standalone" || input.target === "container") {
    env.STORAGE_ORIGIN = env.STORAGE_ORIGIN || "http://localhost:3002";
    env.S3_ENDPOINT = env.S3_ENDPOINT || env.STORAGE_ORIGIN;
    env.S3_PUBLIC_ENDPOINT = env.S3_PUBLIC_ENDPOINT || env.STORAGE_ORIGIN;
    env.S3_REGION = env.S3_REGION || "us-east-1";
    env.S3_BUCKET = env.S3_BUCKET || "default";
    env.S3_ACCESS_KEY_ID = env.S3_ACCESS_KEY_ID || "S3RVER";
    env.S3_SECRET_ACCESS_KEY = env.S3_SECRET_ACCESS_KEY || "S3RVER";
    env.S3_FORCE_PATH_STYLE = env.S3_FORCE_PATH_STYLE || "true";
  }

  if (input.target === "container") {
    env.CACHE_REDIS_URL = env.CACHE_REDIS_URL || "redis://127.0.0.1:6379";
    env.COORDINATION_REDIS_URL =
      env.COORDINATION_REDIS_URL || "redis://127.0.0.1:6379";
    env.QUEUE_REDIS_URL = env.QUEUE_REDIS_URL || "redis://127.0.0.1:6379";
  }

  if (input.target === "cloudflare") {
    env.SERVICE_DEPLOYMENT = "";
    env.CLOUDFLARE_ENV = "cloudflare";
  }

  const processes: SuiteProcessSpec[] = [];
  if (
    (input.target === "standalone" || input.target === "container") &&
    readNodeStorageDriver(env) === "s3" &&
    isLocalS3Endpoint(env.S3_ENDPOINT)
  ) {
    processes.push({
      name: "s3",
      command: process.execPath,
      args: ["--import", "./apps/sitenera/tests/register-alias.mjs", "apps/sitenera/scripts/s3.ts"],
      env: {
        ...env,
        STORAGE_ORIGIN: env.S3_ENDPOINT ?? "",
      },
    });
  }

  processes.push(buildWebProcess(input.target, env));

  processes.push({
    name: "admin",
    command: process.execPath,
    args: ["apps/admin/scripts/dev.mjs", input.target],
    env: {
      ...env,
      PORT: "3001",
      SERVICE_ORIGINS: firstOrigin(env.SERVICE_ORIGINS),
    },
  });

  return {
    mode: "dev",
    target: input.target,
    deployment,
    env,
    processes,
  };
}

export async function probeRemoteBridge(
  env: Readonly<Record<string, unknown>>,
): Promise<BridgePingResult> {
  return callRemoteJson<BridgePingResult>(env, { ping: true });
}

export async function resolveOpsPublicStorageBase(
  root: string,
  target: SuiteTarget,
  remoteOrigin: string,
  ping: BridgePingResult,
): Promise<string | undefined> {
  if (ping.publicStorageBase !== undefined) {
    return readPublicStorageBase({
      SERVICE_REMOTE_PROXY: "true",
      OPS_PUBLIC_STORAGE_BASE: ping.publicStorageBase,
    }, deploymentForSuiteTarget(target));
  }
  const config = await loadTargetEnvFile(root, target, false);
  const origins = [...readCommaSeparated(config.SERVICE_ORIGINS), ...readCommaSeparated(config.REMOTE_SERVICE_ORIGIN)];
  if (!origins.some(origin => new URL(origin).origin === remoteOrigin)) return undefined;
  return readPublicStorageBase(config, deploymentForSuiteTarget(target));
}

export async function bootstrapLocalDatabase(
  root: string,
  plan: SuitePlan,
): Promise<{ migrated: boolean }> {
  if (plan.mode !== "dev") return { migrated: false };
  if (plan.target === "cloudflare") {
    if (!hasD1Databases(await readCloudflareConfig(root))) return { migrated: false };
    const proxy = await openCloudflareProxy(root, "local");
    try {
      if (!proxy.env.DB) return { migrated: false };
      const opened = await openDatabase("workers", { DB: proxy.env.DB });
      try {
        await migrateDatabase(opened.database, root);
        await seedDatabase(opened.database, root);
        return { migrated: true };
      } finally {
        await opened.database.close?.();
        await opened.databases.close();
      }
    } finally {
      await proxy.dispose();
    }
  }

  const opened = await openDatabase(plan.deployment, plan.env);
  try {
    await migrateDatabase(opened.database, root);
    await seedDatabase(opened.database, root);
    return { migrated: true };
  } finally {
    await opened.database.close?.();
    await opened.databases.close();
  }
}

export async function loadSuiteEnvFile(root: string, mode: SuiteMode, target: SuiteTarget) {
  const fileEnv = await loadTargetEnvFile(root, target);
  if (mode === "dev" && target === "cloudflare") {
    const origins = await readCloudflareDevServiceOrigins(root);
    if (origins !== undefined) fileEnv.SERVICE_ORIGINS = origins;
  }
  return fileEnv;
}

export async function loadTargetEnvFile(
  root: string,
  target: SuiteTarget,
  includeLocal = true,
): Promise<Record<string, string>> {
  const content = await readFile(resolve(root, `.env.${target}`), "utf8");
  const environment = readEnvFile(content);
  if (!includeLocal) return environment;
  try {
    const local = await readFile(resolve(root, `.env.${target}.local`), "utf8");
    return { ...environment, ...readEnvFile(local) };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return environment;
    throw error;
  }
}

function mergeEnv(
  fileEnv: Readonly<Record<string, string>>,
  processEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = { ...fileEnv };
  for (const [k, v] of Object.entries(processEnv)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function opsServiceOrigins(value: string | undefined) {
  const configured = readCommaSeparated(serviceOrigins(value));
  const local = ["http://localhost:3000", "http://localhost:3001"];
  return [...configured, ...local.filter((item) => !configured.includes(item))].join(",");
}

function assertOpsBridgeOrigin(origin: string) {
  const host = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    throw new Error("REMOTE_SERVICE_ORIGIN must be the remote site. The ops bridge cannot target the local server.");
  }
}

function serviceOrigins(value: string | undefined) {
  const origins = readCommaSeparated(value);
  return origins.length ? origins.join(",") : "http://localhost:3000,http://localhost:3001";
}

function firstOrigin(value: string) {
  return value.split(",")[0]?.trim() || "http://localhost:3000";
}

export const SUITE_STOP_GRACE_MS = 1_500;

type SuiteChild = {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  pid?: number;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
};

function suiteChildHasExited(child: SuiteChild): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

export function signalSuiteProcess(child: SuiteChild, signal: NodeJS.Signals): void {
  if (child.pid === undefined || suiteChildHasExited(child)) return;
  if (process.platform === "win32") {
    try {
      child.kill(signal);
    } catch {
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
    }
  }
}

export function installSuiteSupervisor(
  children: readonly SuiteChild[],
  options: Readonly<{ graceMs?: number; onStop?: () => void }> = {},
): (exitCode: number) => void {
  const graceMs = options.graceMs ?? SUITE_STOP_GRACE_MS;
  let stopping = false;
  const killGroups = (signal: NodeJS.Signals) => {
    for (const child of children) signalSuiteGroup(child, signal);
  };
  process.on("exit", () => {
    killGroups("SIGKILL");
  });
  const shutdown = (exitCode: number, force = false) => {
    if (stopping) {
      if (!force) return;
      killGroups("SIGKILL");
      process.exit(exitCode);
      return;
    }
    stopping = true;
    options.onStop?.();
    if (force) {
      killGroups("SIGKILL");
      process.exit(exitCode);
      return;
    }
    killGroups("SIGTERM");
    const timer = setTimeout(() => {
      killGroups("SIGKILL");
      process.exit(exitCode);
    }, graceMs);
    void stopSuiteChildren(children, { exitCode, graceMs }).then((code) => {
      clearTimeout(timer);
      process.exit(code);
    });
  };
  process.on("SIGINT", () => shutdown(130, stopping));
  process.on("SIGTERM", () => shutdown(143, stopping));
  process.on("SIGHUP", () => shutdown(129, true));
  return (exitCode) => shutdown(exitCode, false);
}

function signalSuiteGroup(child: SuiteChild, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    try {
      child.kill(signal);
    } catch {
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
    }
  }
}

export function stopSuiteChildren(
  children: readonly SuiteChild[],
  options: Readonly<{ graceMs?: number; exitCode?: number }> = {},
): Promise<number> {
  const graceMs = options.graceMs ?? SUITE_STOP_GRACE_MS;
  const exitCode = options.exitCode ?? 0;
  const pending = new Set(children.filter((child) => !suiteChildHasExited(child)));
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      for (const child of pending) signalSuiteProcess(child, "SIGKILL");
    }, graceMs);
    const finish = () => {
      if (pending.size > 0) return;
      clearTimeout(timer);
      resolve(exitCode);
    };
    for (const child of pending) {
      child.once("exit", () => {
        pending.delete(child);
        finish();
      });
    }
    for (const child of pending) signalSuiteProcess(child, "SIGTERM");
    finish();
  });
}

function isLocalS3Endpoint(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const port = parsed.port || (parsed.protocol === "http:" ? "80" : "443");
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      port === "3002"
    );
  } catch {
    return false;
  }
}
