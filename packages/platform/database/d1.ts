import type {
  Database,
  DatabaseResult,
  DatabaseStatement,
} from "@platform/capability/contracts.ts";
import {
  DatabaseConstraintError,
  type DatabaseConstraintKind,
} from "./error.ts";

type D1Result<T = unknown> = Readonly<{
  success: boolean;
  results?: readonly T[];
  meta?: Readonly<{
    changes?: number;
    rows_read?: number;
    rows_written?: number;
  }>;
}>;

type D1PreparedStatement = Readonly<{
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<D1Result<T>>;
  run<T = unknown>(): Promise<D1Result<T>>;
}>;

export type D1DatabaseBinding = Readonly<{
  prepare(query: string): D1PreparedStatement;
  batch(statements: readonly D1PreparedStatement[]): Promise<readonly D1Result[]>;
}>;

type ReadRows = (statement: D1PreparedStatement, read: () => Promise<readonly unknown[]>) => Promise<readonly unknown[]>;
const concurrentReadBatchSize = 12;

class WorkersD1Statement implements DatabaseStatement {
  readonly inner: D1PreparedStatement;
  private readonly binding: D1DatabaseBinding;
  private readonly readRows?: ReadRows;

  constructor(inner: D1PreparedStatement, binding: D1DatabaseBinding, readRows?: ReadRows) {
    this.inner = inner;
    this.binding = binding;
    this.readRows = readRows;
  }

  belongsTo(binding: D1DatabaseBinding) {
    return this.binding === binding;
  }

  bind(...values: unknown[]) {
    return new WorkersD1Statement(this.inner.bind(...values), this.binding, this.readRows);
  }

  async first<T>() {
    try {
      if (this.readRows) {
        const rows = await this.readRows(this.inner, async () => [await this.inner.first<T>()]);
        return (rows[0] as T | undefined) ?? null;
      }
      return await this.inner.first<T>();
    } catch (error) {
      throw normalizeD1Error(error);
    }
  }

  async all<T>() {
    try {
      const read = async () => (await this.inner.all<T>()).results ?? [];
      const rows = this.readRows ? await this.readRows(this.inner, read) as readonly T[] : await read();
      return { results: [...rows] };
    } catch (error) {
      throw normalizeD1Error(error);
    }
  }

  async run() {
    try {
      return normalizeResult(await this.inner.run());
    } catch (error) {
      throw normalizeD1Error(error);
    }
  }
}

export function createWorkersD1Database(binding: D1DatabaseBinding): Database {
  return workersDatabase(binding);
}

function workersDatabase(binding: D1DatabaseBinding, readRows?: ReadRows): Database {
  return {
    dialect: "sqlite",
    batchConcurrentReads: () => workersDatabase(binding, batchReads(binding)),
    prepare(query) {
      return new WorkersD1Statement(binding.prepare(query), binding, /^\s*select\b/i.test(query) ? readRows : undefined);
    },
    async batch(statements) {
      const inner = statements.map((statement) => {
        if (!(statement instanceof WorkersD1Statement) || !statement.belongsTo(binding)) {
          throw new TypeError("Workers D1 batch received a foreign statement");
        }
        return statement.inner;
      });
      try {
        return (await binding.batch(inner)).map(normalizeResult);
      } catch (error) {
        throw normalizeD1Error(error);
      }
    },
  };
}

function batchReads(binding: D1DatabaseBinding): ReadRows {
  type PendingRead = ReturnType<typeof Promise.withResolvers<readonly unknown[]>> & { statement: D1PreparedStatement; read: () => Promise<readonly unknown[]> };
  let pending: PendingRead[] = [];
  return (statement, read) => {
    const result = Promise.withResolvers<readonly unknown[]>();
    if (!pending.length) queueMicrotask(flush);
    pending.push({ ...result, statement, read });
    return result.promise;
  };

  function flush() {
    const reads = pending;
    pending = [];
    for (let start = 0; start < reads.length; start += concurrentReadBatchSize) void execute(reads.slice(start, start + concurrentReadBatchSize));
  }

  async function execute(reads: readonly PendingRead[]) {
    if (reads.length > 1) {
      try {
        const batch = await binding.batch(reads.map(({ statement }) => statement));
        if (batch.length === reads.length && batch.every(result => result.success)) {
          reads.forEach(({ resolve }, index) => resolve(batch[index]?.results ?? []));
          return;
        }
      } catch {
      }
    }
    for (const { read, resolve, reject } of reads) {
      void Promise.resolve().then(read).then(resolve, reject);
    }
  }
}

export function isD1DatabaseBinding(value: unknown): value is D1DatabaseBinding {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.prepare === "function" && typeof record.batch === "function";
}

function normalizeD1Error(error: unknown): unknown {
  if (error instanceof DatabaseConstraintError) return error;
  const message = error instanceof Error ? error.message : "";
  const matched =
    /(UNIQUE|FOREIGN KEY|NOT NULL|CHECK) constraint failed(?::\s*([A-Za-z0-9_.]+(?:\s*,\s*[A-Za-z0-9_.]+)*))?/i.exec(
      message,
    );
  if (!matched?.[1]) return error;
  const kindByLabel: Record<string, DatabaseConstraintKind> = {
    UNIQUE: "unique",
    "FOREIGN KEY": "foreign_key",
    "NOT NULL": "not_null",
    CHECK: "check",
  };
  const qualified = matched[2]?.split(",").map((value) => value.trim()) ?? [];
  return new DatabaseConstraintError(
    kindByLabel[matched[1].toUpperCase()]!,
    qualified[0]?.split(".")[0],
    qualified.flatMap((value) => value.split(".")[1] ?? []),
    undefined,
    error,
  );
}

function normalizeResult<T>(result: D1Result<T>): DatabaseResult<T> {
  return {
    success: result.success,
    ...(result.results ? { results: [...result.results] } : {}),
    rowsRead: result.meta?.rows_read,
    rowsWritten: result.meta?.changes ?? result.meta?.rows_written ?? 0,
  };
}
