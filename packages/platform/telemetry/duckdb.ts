import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { assertTelemetryWriteSize, telemetryDatasetName, telemetryRetentionDays, type TelemetryDataset, type TelemetryPoint } from "./definition.ts";
import type { TelemetryEngine } from "./engine.ts";
import { compileTelemetryQuery, fieldColumns, readTelemetryRows, type TelemetryQuery } from "./query.ts";

type DuckInstance = Readonly<{
  connect(): Promise<DuckConnection>;
  closeSync(): void;
}>;

type DuckConnection = Readonly<{
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<{ getRowObjectsJS(): Record<string, unknown>[] }>;
  closeSync(): void;
}>;

export const duckdbLockIdleMs = 200;

export async function openDuckDBTelemetry(
  path: string,
  options?: Readonly<{ memory_limit?: string; threads?: string; max_temp_directory_size?: string }>,
): Promise<TelemetryEngine> {
  if (!path.trim()) throw new Error("DuckDB telemetry path is required");
  await mkdir(dirname(path), { recursive: true });
  const specifier = "@duckdb/node-api";
  const { DuckDBInstance } = (await import(/* @vite-ignore */ specifier)) as {
    DuckDBInstance: {
      create(path: string, options?: Record<string, string>): Promise<DuckInstance>;
    };
  };
  let instance: DuckInstance | undefined;
  let connection: DuckConnection | undefined;
  let tail = Promise.resolve();
  let pending = 0;
  let stopped = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const ready = new Map<string, { table: string; weighted: boolean }>();

  const exclusive = <T>(task: () => Promise<T>) => {
    pending += 1;
    if (idle) {
      clearTimeout(idle);
      idle = undefined;
    }
    const run = tail.then(task, task);
    tail = run.then(() => undefined, () => undefined);
    return run.finally(() => {
      pending -= 1;
      if (pending === 0 && !stopped && connection) scheduleIdle();
    });
  };

  const scheduleIdle = () => {
    idle = setTimeout(() => {
      idle = undefined;
      if (pending > 0 || stopped || !connection) return;
      void exclusive(async () => {
        if (pending > 1 || stopped) return;
        release();
      });
    }, duckdbLockIdleMs);
    idle.unref();
  };

  const release = () => {
    ready.clear();
    const currentConnection = connection;
    const currentInstance = instance;
    connection = undefined;
    instance = undefined;
    currentConnection?.closeSync();
    currentInstance?.closeSync();
  };

  const open = async () => {
    if (stopped) throw new Error("DuckDB telemetry is closed");
    if (connection && instance) return;
    const created = await DuckDBInstance.create(path, options);
    try {
      connection = await created.connect() as DuckConnection;
      instance = created;
    } catch (error) {
      created.closeSync();
      throw error;
    }
  };

  const live = () => {
    if (!connection) throw new Error("DuckDB telemetry is closed");
    return connection;
  };

  const ensure = async (dataset: TelemetryDataset) => {
    await open();
    const table = telemetryDatasetName(dataset);
    const existing = ready.get(table);
    if (existing) return existing;
    const blobs = Array.from({ length: 20 }, (_, index) => `blob${index + 1} VARCHAR NOT NULL`);
    const doubles = Array.from({ length: 20 }, (_, index) => `double${index + 1} DOUBLE NOT NULL`);
    await live().run(
      `CREATE TABLE IF NOT EXISTS "${table}" (ts TIMESTAMP NOT NULL, index1 VARCHAR NOT NULL, ${blobs.join(", ")}, ${doubles.join(", ")})`,
    );
    const columns = await live().runAndReadAll(`SELECT name FROM pragma_table_info('${table}') WHERE name = '_sample_interval'`);
    const layout = { table, weighted: columns.getRowObjectsJS().length > 0 };
    ready.set(table, layout);
    return layout;
  };

  return Object.freeze({
    kind: "duckdb",
    accuracy: "exact",
    async write(dataset, points) {
      assertTelemetryWriteSize(points.length);
      if (!points.length) return 0;
      return exclusive(async () => {
        const { table, weighted } = await ensure(dataset);
        for (const point of points) {
          const values = insertValues(dataset, point);
          await live().run(`INSERT INTO "${table}" VALUES (${values}${weighted ? ", 1" : ""})`);
        }
        return points.length;
      });
    },
    async query(dataset, query) {
      return exclusive(async () => {
        const { table, weighted } = await ensure(dataset);
        const sql = compileTelemetryQuery(dataset, table, query, "duckdb", weighted);
        const reader = await live().runAndReadAll(sql);
        const read = readTelemetryRows(reader.getRowObjectsJS(), query.select, weighted);
        return { ...read, accuracy: read.sampled ? "estimated" as const : "exact" as const };
      });
    },
    async maintain(datasets, now) {
      return exclusive(async () => {
        let deleted = 0;
        const cutoff = new Date(now.getTime() - telemetryRetentionDays * 24 * 60 * 60 * 1000);
        const literal = sqlTimestamp(cutoff);
        for (const dataset of datasets) {
          const { table } = await ensure(dataset);
          const reader = await live().runAndReadAll(
            `SELECT count(*) AS deleted FROM "${table}" WHERE ts < ${literal}`,
          );
          deleted += Number(reader.getRowObjectsJS()[0]?.deleted ?? 0);
          await live().run(`DELETE FROM "${table}" WHERE ts < ${literal}`);
        }
        return { strategy: "application" as const, deleted };
      });
    },
    async deleteIndex(dataset, index) {
      await exclusive(async () => {
        const { table } = await ensure(dataset);
        await live().run(`DELETE FROM "${table}" WHERE index1 = ${sqlString(index)}`);
      });
    },
    async close() {
      stopped = true;
      if (idle) clearTimeout(idle);
      idle = undefined;
      await exclusive(async () => {
        release();
      });
    },
  });
}

function insertValues(dataset: TelemetryDataset, point: TelemetryPoint) {
  const columns = fieldColumns(dataset);
  const strings = Array.from({ length: 20 }, (_, index) => {
    const name = dataset.strings[index];
    return sqlString(name ? point.strings[name] ?? "" : "");
  });
  const numbers = Array.from({ length: 20 }, (_, index) => {
    const name = dataset.numbers[index];
    const value = name ? point.numbers[name] ?? 0 : 0;
    if (!Number.isFinite(value)) throw new Error(`Invalid telemetry number: ${name}`);
    return String(value);
  });
  void columns;
  return [sqlTimestamp(point.timestamp), sqlString(point.index), ...strings, ...numbers].join(", ");
}

function sqlTimestamp(value: Date) {
  return `TIMESTAMP '${value.toISOString().slice(0, 19).replace("T", " ")}'`;
}

function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

export type { TelemetryQuery };
