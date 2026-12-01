import type { Coordination } from "@platform/coordination/contracts.ts";
import { createTrackedCoordination } from "@platform/coordination/tracked.ts";

type DurableObjectNamespace = Readonly<{
  idFromName(name: string): unknown;
  get(id: unknown): Readonly<{
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  }>;
}>;

export async function openCoordination(
  environment: Readonly<Record<string, unknown>>,
): Promise<Coordination> {
  const binding = environment.COORDINATION;
  if (!isDurableObjectNamespace(binding)) {
    throw new Error("COORDINATION binding is not configured");
  }
  return createWorkersCoordination(binding);
}

export function createWorkersCoordination(namespace: DurableObjectNamespace): Coordination {
  return createTrackedCoordination(async (resourceName, ttlMs) => {
    const response = await namespace
      .get(namespace.idFromName(resourceName))
      .fetch("https://coordination.internal/claim", {
        method: "POST",
        body: JSON.stringify({ ttlMs }),
      });
    if (!response.ok) throw new Error(`Coordination claim failed: ${response.status}`);
    const body = (await response.json()) as { claimed?: boolean };
    return body.claimed === true;
  });
}

function isDurableObjectNamespace(value: unknown): value is DurableObjectNamespace {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.idFromName === "function" && typeof candidate.get === "function";
}
