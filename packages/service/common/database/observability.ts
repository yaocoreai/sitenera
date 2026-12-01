import type {
  Database,
  DatabaseDiagnostics,
  DatabaseStatement,
} from "@platform/capability/contracts.ts";

type Metrics = {
  operations: number;
  failures: number;
  slowQueries: number;
  totalDurationMs: number;
  maxDurationMs: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  recentSlowQueries: { query: string; durationMs: number; occurredAt: string }[];
};

class ObservedStatement implements DatabaseStatement {
  readonly inner: DatabaseStatement;
  private readonly query: string;
  private readonly observe: <T>(query: string, operation: () => Promise<T>) => Promise<T>;

  constructor(
    inner: DatabaseStatement,
    query: string,
    observe: <T>(query: string, operation: () => Promise<T>) => Promise<T>,
  ) {
    this.inner = inner;
    this.query = query;
    this.observe = observe;
  }

  bind(...values: unknown[]) {
    return new ObservedStatement(this.inner.bind(...values), this.query, this.observe);
  }

  first<T>() {
    return this.observe(this.query, () => this.inner.first<T>());
  }

  all<T>() {
    return this.observe(this.query, () => this.inner.all<T>());
  }

  run() {
    return this.observe(this.query, () => this.inner.run());
  }
}

export function observeDatabase<TDatabase extends Database>(
  database: TDatabase,
  slowQueryMs = 250,
): TDatabase & { diagnostics(): DatabaseDiagnostics } {
  const metrics: Metrics = {
    operations: 0,
    failures: 0,
    slowQueries: 0,
    totalDurationMs: 0,
    maxDurationMs: 0,
    recentSlowQueries: [],
  };
  let connected = true;
  const observe = async <T>(query: string, operation: () => Promise<T>): Promise<T> => {
    const startedAt = performance.now();
    try {
      const result = await operation();
      finish(query, startedAt, true);
      return result;
    } catch (error) {
      finish(query, startedAt, false);
      throw error;
    }
  };
  const finish = (query: string, startedAt: number, success: boolean) => {
    const durationMs = Math.max(0, performance.now() - startedAt);
    const occurredAt = new Date().toISOString();
    metrics.operations += 1;
    metrics.totalDurationMs += durationMs;
    metrics.maxDurationMs = Math.max(metrics.maxDurationMs, durationMs);
    if (success) metrics.lastSuccessAt = occurredAt;
    else {
      metrics.failures += 1;
      metrics.lastFailureAt = occurredAt;
    }
    connected = success;
    if (durationMs >= slowQueryMs) {
      metrics.slowQueries += 1;
      metrics.recentSlowQueries.unshift({
        query: sanitizeQuery(query),
        durationMs,
        occurredAt,
      });
      metrics.recentSlowQueries.length = Math.min(metrics.recentSlowQueries.length, 20);
    }
  };
  const unwrap = (statements: readonly DatabaseStatement[]) => statements.map((statement) =>
    statement instanceof ObservedStatement ? statement.inner : statement,
  );
  return wrap(database);

  function wrap<T extends Database>(database: T): T & { diagnostics(): DatabaseDiagnostics } {
    const batchConcurrentReads = database.batchConcurrentReads?.bind(database);
    const mysqlLockedBatch = database.mysqlLockedBatch?.bind(database);
    return {
      ...database,
      ...(batchConcurrentReads && {
        batchConcurrentReads: () => wrap(batchConcurrentReads()),
      }),
      ...(database.prepareCompiledQuery && {
        prepareCompiledQuery(query: import("@platform/database/query.ts").DatabaseQuery) {
          return new ObservedStatement(database.prepareCompiledQuery!(query), query.kind+" "+query.table, observe);
        }
      }),
      prepare(query) {
        return new ObservedStatement(database.prepare(query), query, observe);
      },
      batch(statements) {
        return observe(`batch(${statements.length})`, () => database.batch(unwrap(statements)));
      },
      ...(mysqlLockedBatch && {
        mysqlLockedBatch(lock: string, prepare: () => readonly DatabaseStatement[], isolation?: "serializable") {
          return observe("mysql locked batch", () => mysqlLockedBatch(lock, () => unwrap(prepare()), isolation));
        },
      }),
      diagnostics(): DatabaseDiagnostics {
        return {
          connected,
          ...metrics,
          recentSlowQueries: [...metrics.recentSlowQueries],
        };
      },
    };
  }
}

function sanitizeQuery(query: string) {
  return query.replace(/\s+/g, " ").trim().slice(0, 240);
}
