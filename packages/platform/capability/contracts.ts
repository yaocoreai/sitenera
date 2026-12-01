export type DatabaseResult<T = unknown> = Readonly<{
  success: boolean;
  results?: readonly T[];
  rowsRead?: number;
  rowsWritten?: number;
}>;

export interface DatabaseStatement {
  bind(...values: unknown[]): DatabaseStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<Readonly<{ results: T[] }>>;
  run(): Promise<DatabaseResult>;
}

export type DatabaseDiagnostics = Readonly<{
  connected: boolean;
  operations: number;
  failures: number;
  slowQueries: number;
  totalDurationMs: number;
  maxDurationMs: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  recentSlowQueries: readonly {
    query: string;
    durationMs: number;
    occurredAt: string;
  }[];
}>;

export interface Database {
  readonly dialect?: import("../database/query.ts").SqlDialect;
  batchConcurrentReads?(): Database;
  prepareCompiledQuery?(query: import("@platform/database/query.ts").DatabaseQuery): DatabaseStatement;
  prepare(query: string): DatabaseStatement;
  batch(statements: readonly DatabaseStatement[]): Promise<readonly DatabaseResult[]>;
  mysqlLockedBatch?(
    lock: string,
    prepare: () => readonly DatabaseStatement[],
    isolation?: "serializable",
  ): Promise<readonly DatabaseResult[]>;
  diagnostics?(): DatabaseDiagnostics;
  close?(): void | Promise<void>;
}

export type AppDatabase = Database &
  Readonly<{
    names: readonly string[];
    db(name: string): Database;
  }>;

export type NamedDatabases = Readonly<{
  names: readonly string[];
  get(name: string): Database;
  close(): Promise<void>;
  drop?(name: string): void;
}>;

export type { Cache } from "@platform/cache/contracts.ts";
export type { Coordination } from "@platform/coordination/contracts.ts";

export interface ServiceCapabilities {}
