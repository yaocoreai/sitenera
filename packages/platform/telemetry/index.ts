import { readOptionalString } from "@platform/environment/read.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { TelemetryEngine } from "./engine.ts";

const defaultPath = "packages/platform/runtime/duckdb/telemetry.duckdb";

export async function openTelemetry(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<TelemetryEngine> {
  if (deployment === "workers") {
    const { openCloudflareTelemetry } = await import("./cloudflare.ts");
    return openCloudflareTelemetry(environment);
  }
  const socket = readOptionalString(environment.TELEMETRY_DUCKDB_SOCKET, "TELEMETRY_DUCKDB_SOCKET");
  if (socket) {
    const { openSocketTelemetry } = await import("./socket.ts");
    return openSocketTelemetry(socket);
  }
  const [{ openDuckDBTelemetry }, { resolveRepositoryPath }] = await Promise.all([
    import("./duckdb.ts"),
    import("@platform/environment/repository.ts"),
  ]);
  const path = resolveRepositoryPath(
    readOptionalString(environment.TELEMETRY_DUCKDB_PATH, "TELEMETRY_DUCKDB_PATH") ?? defaultPath,
  );
  return openDuckDBTelemetry(path);
}

export type { TelemetryEngine, TelemetryQueryResult } from "./engine.ts";
export type { TelemetryDataset, TelemetryPoint } from "./definition.ts";
export type { TelemetryQuery } from "./query.ts";
