import type { ServiceDeployment, ServiceMode } from "../runtime/deployment.ts";
import type { ServiceHost } from "./host.ts";

export type DocumentConsentMode = (geo: { countryCode?: string; regionCode?: string; isEuCountry?: boolean }) => "opt-in" | "opt-out" | "open";

export type ServiceAppContextPort = {
  configuration: { allowedOrigins: readonly string[]; documentConsentMode?: DocumentConsentMode };
  platform: {
    deployment: ServiceDeployment;
    mode: ServiceMode;
    environment: Readonly<Record<string, unknown>>;
  };
  geo(): Promise<{ resolve(context: never): Promise<{ countryCode?: string; regionCode?: string; isEuCountry?: boolean }> }>;
};

type Resolver = (host: ServiceHost) => ServiceAppContextPort;

const contextKey = Symbol.for("platform.service.context");
const registry = globalThis as typeof globalThis & { [contextKey]?: Resolver };

export function registerServiceAppContext(next: Resolver) {
  registry[contextKey] = next;
}

export function resolveServiceAppContext(host: ServiceHost): ServiceAppContextPort {
  const resolver = registry[contextKey];
  if (!resolver) throw new Error("Service application is not registered");
  return resolver(host);
}
