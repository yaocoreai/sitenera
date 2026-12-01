import type { ServiceHost } from "./host.ts";
import type { PublicationRecovery } from "@platform/cache/publication-read.ts";

export type ServiceCallOutcome = {
  status: number;
  result?: {
    type?: string;
    data?: unknown;
    body?: BodyInit | null;
    contentType?: string;
  };
};

export type ServiceRuntimePort = {
  handle(input: Request): Promise<ServiceCallOutcome>;
};

type OpenRuntime = (host: ServiceHost) => Promise<ServiceRuntimePort>;

const runtimeKey = Symbol.for("platform.service.runtime");
const nodeRuntimeKey = Symbol.for("platform.service.nodeRuntime");
const publicationRecoveryKey = Symbol.for("platform.service.publicationRecovery");
type RecoverPublication = (host: ServiceHost, url: string) => ReturnType<PublicationRecovery>;
const registry = globalThis as typeof globalThis & {
  [runtimeKey]?: OpenRuntime;
  [nodeRuntimeKey]?: OpenRuntime;
  [publicationRecoveryKey]?: RecoverPublication;
};

let openRuntime: OpenRuntime | undefined;

export function registerServiceRuntime(open: OpenRuntime) {
  openRuntime = open;
  registry[runtimeKey] = open;
}

export function registerNodeServiceRuntime(open: OpenRuntime) {
  registry[nodeRuntimeKey] = open;
}

export function readNodeServiceRuntime() {
  return registry[nodeRuntimeKey];
}

export function registerNodePublicationRecovery(recover: RecoverPublication) {
  registry[publicationRecoveryKey] = recover;
}

export function readNodePublicationRecovery() {
  return registry[publicationRecoveryKey];
}

export function createServiceRuntime(host: ServiceHost): Promise<ServiceRuntimePort> {
  const open = openRuntime ?? registry[runtimeKey];
  if (!open) throw new Error("Service runtime is not registered");
  return open(host);
}
