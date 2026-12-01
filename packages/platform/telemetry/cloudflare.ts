import { isWorkersPlatformLimitError } from "@platform/queue/workers-limit.ts";
import { assertTelemetryWriteSize, telemetryBindingName, telemetryDatasetName, type TelemetryDataset, type TelemetryPoint } from "./definition.ts";
import type { TelemetryEngine } from "./engine.ts";
import { compileTelemetryQuery, fieldColumns, readTelemetryRows } from "./query.ts";

type AnalyticsBinding = Readonly<{
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}>;

export function openCloudflareTelemetry(
  environment: Readonly<Record<string, unknown>>,
): TelemetryEngine {
  const engine: TelemetryEngine = {
    kind: "cloudflare",
    accuracy: "estimated",
    async write(dataset, points) {
      assertTelemetryWriteSize(points.length);
      const binding = environment[telemetryBindingName(dataset)];
      if (!isBinding(binding)) throw new Error(`${telemetryBindingName(dataset)} binding is required`);
      for (const point of points) binding.writeDataPoint(encodePoint(dataset, point));
      return points.length;
    },
    async query(dataset, query) {
      const accountId = stringValue(environment.TELEMETRY_ACCOUNT_ID);
      const token = stringValue(environment.TELEMETRY_API_TOKEN);
      if (!accountId || !token) {
        return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry SQL API is not configured" };
      }
      const sql = compileTelemetryQuery(dataset, telemetryDatasetName(dataset), query, "cloudflare");
      try {
        const response = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: sql,
          },
        );
        if (!response.ok) {
          const detail = await response.text();
          if (response.status === 404 || isMissingDataset(detail)) {
            return { rows: [], sampled: false, accuracy: "estimated" };
          }
          const limited = platformLimitResult(new Error(detail));
          if (limited) return limited;
          return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed" };
        }
        const payload = await response.json() as { data?: Record<string, unknown>[] };
        const read = readTelemetryRows(payload.data ?? [], query.select, true);
        return { rows: read.rows, sampled: read.sampled, accuracy: "estimated" };
      } catch (error) {
        return platformLimitResult(error) ?? { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed" };
      }
    },
    async maintain() {
      return { strategy: "backend-managed", deleted: 0 };
    },
    async deleteIndex() {
      return undefined;
    },
    async close() {
      return undefined;
    },
  };
  return Object.freeze(engine);
}

function encodePoint(dataset: TelemetryDataset, point: TelemetryPoint) {
  const columns = fieldColumns(dataset);
  void columns;
  return {
    indexes: [point.index],
    blobs: Array.from({ length: dataset.strings.length }, (_, index) => point.strings[dataset.strings[index]] ?? ""),
    doubles: Array.from({ length: dataset.numbers.length }, (_, index) => point.numbers[dataset.numbers[index]] ?? 0),
  };
}

function isBinding(value: unknown): value is AnalyticsBinding {
  return Boolean(value && typeof value === "object" && "writeDataPoint" in value && typeof value.writeDataPoint === "function");
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function platformLimitResult(error: unknown) {
  if (!isWorkersPlatformLimitError(error)) return undefined;
  const platformLimit = error instanceof Error && error.message ? error.message : "too many requests";
  return { rows: [], sampled: false, accuracy: "estimated" as const, unavailable: "Telemetry query failed", platformLimit };
}

function isMissingDataset(detail: string) {
  return /dataset|table/i.test(detail) && /not found|does not exist|doesn't exist|unknown/i.test(detail);
}
