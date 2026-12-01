import type { TelemetryDataset, TelemetryPoint } from "./definition.ts";
import type { TelemetryQuery } from "./query.ts";

export type TelemetryAccuracy = "exact" | "estimated";

export type TelemetryQueryResult = Readonly<{
  rows: readonly Record<string, string | number | null>[];
  sampled: boolean;
  accuracy: TelemetryAccuracy;
  unavailable?: string;
  platformLimit?: string;
}>;

export type TelemetryMaintenance = Readonly<{
  strategy: "application" | "backend-managed";
  deleted: number;
}>;

export type TelemetryEngine = Readonly<{
  kind: "duckdb" | "cloudflare";
  accuracy: TelemetryAccuracy;
  write(dataset: TelemetryDataset, points: readonly TelemetryPoint[]): Promise<number>;
  query(dataset: TelemetryDataset, query: TelemetryQuery): Promise<TelemetryQueryResult>;
  maintain(datasets: readonly TelemetryDataset[], now: Date): Promise<TelemetryMaintenance>;
  deleteIndex(dataset: TelemetryDataset, index: string): Promise<void>;
  close(): Promise<void>;
}>;
