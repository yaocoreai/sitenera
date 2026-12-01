import { AsyncLocalStorage } from "node:async_hooks";
import type { Database, NamedDatabases } from "@platform/capability/contracts.ts";
import type { ServiceDeployment, ServiceMode } from "@platform/runtime/deployment.ts";
import { readProcessDeployment, readServiceMode } from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";

export type ServiceHost = Readonly<{
  environment: Readonly<Record<string, unknown>>;
  deployment: ServiceDeployment;
  mode: ServiceMode;
  database?: Database | (() => Database | Promise<Database>);
  databases?: NamedDatabases | (() => NamedDatabases | Promise<NamedDatabases>);
}>;

const fallbackProcessEnvironment: Readonly<Record<string, unknown>> = Object.freeze({});
type WorkersWaitUntil = (promise: Promise<unknown>) => void;
type WorkersCachePurge = (options: { tags: string[] }) => Promise<unknown>;
const workersScope = new AsyncLocalStorage<Readonly<{
  environment: Readonly<Record<string, unknown>>;
  waitUntil?: WorkersWaitUntil;
  cachePurge?: WorkersCachePurge;
}>>();

export function runWithWorkersEnvironment<T>(
  environment: Readonly<Record<string, unknown>>,
  run: () => T,
  waitUntil?: WorkersWaitUntil,
  cachePurge?: WorkersCachePurge,
): T {
  return workersScope.run({ environment, waitUntil, cachePurge }, run);
}

function getWorkersEnvironment(): Readonly<Record<string, unknown>> | undefined {
  return workersScope.getStore()?.environment;
}

export function readWorkersRequestWaitUntil() {
  return workersScope.getStore()?.waitUntil;
}

export function readWorkersCachePurge() {
  return workersScope.getStore()?.cachePurge;
}

export function readServiceHost(locals: unknown): ServiceHost {
  const runtimeEnvironment = readRuntimeEnvironment(locals);
  if (runtimeEnvironment) {
    return Object.freeze({
      environment: runtimeEnvironment,
      deployment: "workers",
      mode: readServiceMode(runtimeEnvironment),
    });
  }
  const environment = readProcessEnvironment();
  const deployment = readHostDeployment(environment);
  return Object.freeze({
    environment,
    deployment,
    mode: readServiceMode(environment),
  });
}

function readRuntimeEnvironment(locals: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isRecord(locals)) return undefined;
  if (isRecord(locals.env)) return locals.env;
  if (isRecord(locals.cfContext) && isRecord(locals.cfContext.env)) return locals.cfContext.env;
  if (isRecord(locals.runtime)) {
    try {
      if (isRecord(locals.runtime.env)) return locals.runtime.env;
    } catch {
      // Astro v6 Cloudflare adapter throws on locals.runtime.env getter; fall through.
    }
  }
  const activeWorkersEnvironment = getWorkersEnvironment();
  if ((isRecord(locals.cfContext) || isRecord(locals.runtime)) && activeWorkersEnvironment) {
    return activeWorkersEnvironment;
  }
  return undefined;
}

export function readProcessEnvironment(): Readonly<Record<string, unknown>> {
  const candidate = (globalThis as { process?: { env?: Readonly<Record<string, unknown>> } }).process;
  return candidate?.env ?? fallbackProcessEnvironment;
}

function readHostDeployment(
  environment: Readonly<Record<string, unknown>>,
): ServiceDeployment {
  return readProcessDeployment(environment, {
    allowWorkers: isRemoteProxyEnabled(environment),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}
