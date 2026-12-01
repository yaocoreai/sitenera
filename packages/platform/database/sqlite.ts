import type { Database, DatabaseResult, DatabaseStatement } from "@platform/capability/contracts.ts";
import { cachedValue } from "./bounded-cache.ts";
import {
  DatabaseConstraintError,
  type DatabaseConstraintKind,
} from "./error.ts";

const preparedStatementCacheLimit = 512;
const ddlStatementPattern = /^\s*(create|alter|drop|reindex|vacuum|analyze)\b/i;

type BoundStatement = Readonly<{
  query: string;
  values: readonly unknown[];
}>;

type SqliteStatementHandle = {
  reader: boolean;
  get(...values: unknown[]): unknown;
  all(...values: unknown[]): unknown[];
  run(...values: unknown[]): { changes: number };
};

type SqliteNative = {
  pragma(source: string): unknown;
  prepare(sql: string): SqliteStatementHandle;
  transaction<T>(fn: (value: T) => DatabaseResult[]): (value: T) => DatabaseResult[];
  exec(sql: string): void;
  close(): void;
};

type SqliteConstructor = new (filename: string) => SqliteNative;

type PrepareStatement = (query: string) => SqliteStatementHandle;

class SqliteStatement implements DatabaseStatement {
  private readonly database: SqliteNative;
  private readonly prepareStatement: PrepareStatement;
  readonly bound: BoundStatement;

  constructor(database: SqliteNative, prepareStatement: PrepareStatement, bound: BoundStatement) {
    this.database = database;
    this.prepareStatement = prepareStatement;
    this.bound = bound;
  }

  belongsTo(database: SqliteNative) {
    return this.database === database;
  }

  bind(...values: unknown[]): DatabaseStatement {
    return new SqliteStatement(this.database, this.prepareStatement, { ...this.bound, values });
  }

  async first<T>(): Promise<T | null> {
    try {
      return (this.prepareStatement(this.bound.query).get(...this.bound.values) as T | undefined) ?? null;
    } catch (error) {
      throw normalizeSqliteError(error);
    }
  }

  async all<T>(): Promise<Readonly<{ results: T[] }>> {
    try {
      return {
        results: this.prepareStatement(this.bound.query).all(...this.bound.values) as T[],
      };
    } catch (error) {
      throw normalizeSqliteError(error);
    }
  }

  async run(): Promise<DatabaseResult> {
    try {
      const result = this.prepareStatement(this.bound.query).run(...this.bound.values);
      return { success: true, rowsWritten: result.changes };
    } catch (error) {
      throw normalizeSqliteError(error);
    }
  }
}

export type SqliteDatabase = Database &
  Readonly<{
    close(): void;
    execute(sql: string): void;
  }>;

export async function loadSqliteConstructor(): Promise<SqliteConstructor> {
  const specifier = "better-sqlite3";
  const imported = (await import(/* @vite-ignore */ specifier)) as { default: SqliteConstructor };
  return imported.default;
}

export function createSqliteDatabase(
  filename: string,
  Sqlite: SqliteConstructor,
): SqliteDatabase {
  const sqlite = new Sqlite(filename);
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("temp_store = MEMORY");
  sqlite.pragma("cache_size = -64000");
  sqlite.pragma("mmap_size = 268435456");
  const preparedStatements = new Map<string, SqliteStatementHandle>();
  const prepareStatement: PrepareStatement = (query) => {
    if (ddlStatementPattern.test(query)) {
      preparedStatements.clear();
      return sqlite.prepare(query);
    }
    return cachedValue(preparedStatements, query, preparedStatementCacheLimit, (sql) => sqlite.prepare(sql));
  };
  return {
    dialect: "sqlite",
    prepare(query) {
      return new SqliteStatement(sqlite, prepareStatement, { query, values: [] });
    },
    async batch(statements) {
      const execute = sqlite.transaction((items: readonly DatabaseStatement[]) =>
        items.map((item) => {
          if (!(item instanceof SqliteStatement) || !item.belongsTo(sqlite)) {
            throw new Error("Database batch received a statement from another adapter");
          }
          const prepared = prepareStatement(item.bound.query);
          if (prepared.reader) {
            const results = prepared.all(...item.bound.values);
            return { success: true, results, rowsRead: results.length } satisfies DatabaseResult;
          }
          const result = prepared.run(...item.bound.values);
          return { success: true, rowsWritten: result.changes } satisfies DatabaseResult;
        }),
      );
      try {
        return execute(statements);
      } catch (error) {
        throw normalizeSqliteError(error);
      }
    },
    close: () => {
      preparedStatements.clear();
      sqlite.close();
    },
    execute: (sql) => {
      preparedStatements.clear();
      sqlite.exec(sql);
    },
  };
}

function normalizeSqliteError(error: unknown): unknown {
  if (error instanceof DatabaseConstraintError) return error;
  const code =
    typeof error === "object" && error && "code" in error ? String(error.code) : "";
  if (!code.startsWith("SQLITE_CONSTRAINT")) return error;
  const message = error instanceof Error ? error.message : "";
  const kind: DatabaseConstraintKind | undefined =
    code.endsWith("_UNIQUE") || code.endsWith("_PRIMARYKEY")
      ? "unique"
      : code.endsWith("_FOREIGNKEY")
        ? "foreign_key"
        : code.endsWith("_NOTNULL")
          ? "not_null"
          : code.endsWith("_CHECK")
            ? "check"
            : undefined;
  if (!kind) return error;
  const target = /constraint failed:\s*([A-Za-z0-9_.]+(?:\s*,\s*[A-Za-z0-9_.]+)*)/i.exec(
    message,
  )?.[1];
  const qualified = target?.split(",").map((value) => value.trim()) ?? [];
  const table = qualified[0]?.split(".")[0];
  const columns = qualified.flatMap((value) => value.split(".")[1] ?? []);
  const constraint =
    kind === "check" ? /CHECK constraint failed:\s*([A-Za-z0-9_]+)/i.exec(message)?.[1] : undefined;
  return new DatabaseConstraintError(kind, table, columns, constraint, error);
}
