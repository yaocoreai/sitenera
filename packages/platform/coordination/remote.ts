import { callRemoteJson, packCapabilityCall } from "@platform/remote/client.ts";
import { validateCoordinationClaim } from "@platform/coordination/claim.ts";
import type {
  Coordination,
  CoordinationDiagnostics,
} from "@platform/coordination/contracts.ts";

export function openRemoteCoordination(
  environment: Readonly<Record<string, unknown>>,
): Coordination {
  return {
    async claim(resourceName: string, ttlMs: number): Promise<boolean> {
      validateCoordinationClaim(resourceName, ttlMs);
      return callRemoteJson<boolean>(
        environment,
        packCapabilityCall("coordination", "claim", [resourceName, ttlMs]),
      );
    },
    async diagnostics(): Promise<CoordinationDiagnostics> {
      return callRemoteJson<CoordinationDiagnostics>(
        environment,
        packCapabilityCall("coordination", "diagnostics"),
      );
    },
  };
}
