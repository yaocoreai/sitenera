import { compileQuery } from "./query.ts";
import { errorText, log } from "@platform/log/index.ts";
import type { Database, DatabaseResult, DatabaseStatement } from "@platform/capability/contracts.ts";
import {
  DatabaseConstraintError,
  type DatabaseConstraintKind,
} from "./error.ts";
import { cachedValue } from "./bounded-cache.ts";
import { postgresSubsetSupportStatements, translateSqliteSubsetSqlForPostgres } from "./postgres-subset-sql.ts";

const postgresSqlCacheLimit = 1024;
const postgresSqlCache = new Map<string, string>();
const postgresSubsetReadyClients = new WeakMap<object, true>();

export type PostgresQueryResult = Readonly<{
  rows: readonly Record<string, unknown>[];
  rowCount: number | null;
  command: string;
}>;

export type PostgresConnection = Readonly<{
  query(sql: string, values?: readonly unknown[]): Promise<PostgresQueryResult>;
  release(discard?: unknown): void;
}>;

export type PostgresConnectionPool = Readonly<{
  connect(): Promise<PostgresConnection>;
  end(): Promise<void>;
}>;

type PostgresErrorFields = Readonly<{
  code?: unknown;
  table?: unknown;
  column?: unknown;
  constraint?: unknown;
  detail?: unknown;
  message?: unknown;
}>;

type PgClient = {
  query(sql: string, values?: readonly unknown[]): Promise<{
    rows: Record<string, unknown>[];
    rowCount: number | null;
    command: string;
  }>;
  release(discard?: unknown): void;
  on(event: "error", listener: (error: unknown) => void): void;
  removeListener(event: "error", listener: (error: unknown) => void): void;
};

type PgPool = {
  connect(): Promise<PgClient>;
  end(): Promise<void>;
  on(event: "error", listener: (error: unknown) => void): void;
};

type PgPoolConstructor = new (config: {
  connectionString: string;
  allowExitOnIdle: boolean;
  max?: number;
}) => PgPool;

const constraintKinds: Readonly<Record<string, DatabaseConstraintKind>> = {
  "23505": "unique",
  "23503": "foreign_key",
  "23502": "not_null",
  "23514": "check",
};

class PostgresStatement implements DatabaseStatement {
  private readonly pool: PostgresConnectionPool;
  readonly native: boolean;
  readonly queryText: string;
  readonly values: readonly unknown[];

  constructor(pool: PostgresConnectionPool, queryText: string, values: readonly unknown[], native = false) {
    this.native = native;
    this.pool = pool;
    this.queryText = queryText;
    this.values = values;
  }

  belongsTo(pool: PostgresConnectionPool) {
    return this.pool === pool;
  }

  bind(...values: unknown[]) {
    return new PostgresStatement(this.pool, this.queryText, values, this.native);
  }

  async first<T>() {
    const result = await this.execute();
    return (result.rows[0] as T | undefined) ?? null;
  }

  async all<T>() {
    const result = await this.execute();
    return { results: [...result.rows] as T[] };
  }

  async run() {
    return toRunResult(await this.execute());
  }

  private async execute() {
    const connection = await this.pool.connect();
    try {
      return await querySubset(connection, this.queryText, this.values, this.native);
    } catch (error) {
      throw normalizePostgresError(error);
    } finally {
      connection.release();
    }
  }
}

export type PostgresDatabase = Database & Readonly<{ close(): Promise<void> }>;

export async function loadPgPool(): Promise<PgPoolConstructor> {
  const specifier = "pg";
  const imported = (await import(/* @vite-ignore */ specifier)) as { Pool: PgPoolConstructor };
  return imported.Pool;
}

export function createPostgresDatabase(
  connectionString: string,
  Pool: PgPoolConstructor,
  options: Readonly<{ max?: number }> = {},
): PostgresDatabase {
  const pool = new Pool({
    connectionString,
    allowExitOnIdle: true,
    max: options.max ?? 20,
  });
  pool.on("error", (error) => {
    log.error({ module: "database", feature: "postgres", error: errorText(error) });
  });
  return createPostgresDatabaseFromPool({
    async connect() {
      const client = await pool.connect();
      const absorbClientError = () => {};
      client.on("error", absorbClientError);
      const connection = {
        query: (sql: string, values?: readonly unknown[]) => readQueryResult(client, sql, values),
        release(discard?: unknown) {
          client.removeListener("error", absorbClientError);
          if (!discard) client.release();
          else client.release(discard instanceof Error ? discard : true);
        },
      };
      Object.defineProperty(connection, "sqliteSubsetReady", {
        configurable: true,
        enumerable: false,
        get: () => postgresSubsetReadyClients.has(client),
        set: (ready: boolean) => {
          if (ready) postgresSubsetReadyClients.set(client, true);
          else postgresSubsetReadyClients.delete(client);
        },
      });
      return connection;
    },
    end: () => pool.end(),
  });
}

export function createPostgresDatabaseFromPool(pool: PostgresConnectionPool): PostgresDatabase {
  return {
    dialect: "postgres",
    prepareCompiledQuery(query) {
      const {sql,values} = compileQuery(query,"postgres");
      return new PostgresStatement(pool,sql,[],true).bind(...values);
    },
    prepare(query) {
      return new PostgresStatement(pool, query, []);
    },
    async batch(statements) {
      const bound = statements.map((statement) => {
        if (!(statement instanceof PostgresStatement) || !statement.belongsTo(pool)) {
          throw new Error("Database batch received a statement from another adapter");
        }
        return statement;
      });
      if (!bound.length) return [];
      const connection = await pool.connect();
      let started = false;
      let discard: unknown;
      try {
        if (bound.some(statement => !statement.native)) await ensureSqliteSubsetFunctions(connection);
        await connection.query("begin");
        started = true;
        const results: DatabaseResult[] = [];
        for (const statement of bound) {
          if (statementUsesChanges(statement.queryText)) {
            const written = results.at(-1)?.rowsWritten ?? 0;
            await connection.query("select set_config('sqlite.changes', $1, true)", [String(written)]);
          }
          results.push(toBatchResult(await querySubset(connection, statement.queryText, statement.values, statement.native)));
        }
        await connection.query("commit");
        return results;
      } catch (error) {
        if (started) {
          try {
            await connection.query("rollback");
          } catch (rollbackError) {
            discard = rollbackError;
          }
        }
        throw normalizePostgresError(error);
      } finally {
        connection.release(discard);
      }
    },
    close: closeOnce(() => pool.end()),
  };
}

export function normalizePostgresError(error: unknown): unknown {
  if (error instanceof DatabaseConstraintError) return error;
  if (!error || typeof error !== "object") return error;
  const fields = error as PostgresErrorFields;
  const kind = constraintKinds[typeof fields.code === "string" ? fields.code : ""];
  if (!kind) return error;
  const detail = typeof fields.detail === "string" ? fields.detail : undefined;
  const column = textField(fields.column) ?? columnFromMessage(fields.message, kind);
  const table = textField(fields.table) ?? tableFromMessage(fields.message, kind);
  const constraint = textField(fields.constraint) ?? constraintFromMessage(fields.message, kind);
  return new DatabaseConstraintError(
    kind,
    table,
    column ? [column] : columnsFromDetail(detail),
    constraint,
    error,
  );
}

function statementUsesChanges(sql: string) {
  return /\bchanges\s*\(/i.test(sql);
}

async function querySubset(
  connection: PostgresConnection,
  query: string,
  values: readonly unknown[],
  native = false,
) {
  if (native) return connection.query(query, values);
  await ensureSqliteSubsetFunctions(connection);
  return connection.query(
    cachedValue(postgresSqlCache, query, postgresSqlCacheLimit, translateSqliteSubsetSqlForPostgres),
    values,
  );
}

async function ensureSqliteSubsetFunctions(connection: PostgresConnection) {
  const ready = connection as PostgresConnection & { sqliteSubsetReady?: boolean };
  if (ready.sqliteSubsetReady) return;
  await connection.query(postgresSubsetSupportStatements.join(";\n"));
  ready.sqliteSubsetReady = true;
}

async function readQueryResult(
  client: {
    query(sql: string, values?: readonly unknown[]): Promise<{
      rows: Record<string, unknown>[];
      rowCount: number | null;
      command: string;
      fields?: readonly { name: string; dataTypeID: number }[];
    }>;
  },
  sql: string,
  values?: readonly unknown[],
): Promise<PostgresQueryResult> {
  const result = values?.length ? await client.query(sql, [...values]) : await client.query(sql);
  for (const field of result.fields ?? []) {
    if (field.dataTypeID !== 16 && field.dataTypeID !== 20 && field.dataTypeID !== 1700) continue;
    for (const row of result.rows) {
      const value = row[field.name];
      if (typeof value === "boolean") row[field.name] = Number(value);
      if (typeof value === "string" && /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value))) row[field.name] = Number(value);
    }
  }
  return { rows: result.rows, rowCount: result.rowCount, command: result.command };
}

function toBatchResult(result: PostgresQueryResult): DatabaseResult {
  if (result.command.toUpperCase() === "SELECT") {
    return { success: true, results: [...result.rows], rowsRead: result.rows.length };
  }
  return { success: true, rowsWritten: result.rowCount ?? 0 };
}

function toRunResult(result: PostgresQueryResult): DatabaseResult {
  if (result.command.toUpperCase() === "SELECT") return { success: true, rowsWritten: 0 };
  return { success: true, rowsWritten: result.rowCount ?? 0 };
}

function columnsFromDetail(detail: string | undefined) {
  const list = /Key \(([^)]+)\)=/i.exec(detail ?? "")?.[1];
  if (!list) return [];
  return list
    .split(",")
    .map((column) => column.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

function columnFromMessage(message: unknown, kind: DatabaseConstraintKind) {
  if (kind !== "not_null" || typeof message !== "string") return undefined;
  return /column "([^"]+)"/i.exec(message)?.[1];
}

function tableFromMessage(message: unknown, kind: DatabaseConstraintKind) {
  if (typeof message !== "string") return undefined;
  if (kind === "not_null") return /of relation "([^"]+)"/i.exec(message)?.[1];
  if (kind === "foreign_key") return /on table "([^"]+)"/i.exec(message)?.[1];
  if (kind === "check") return /relation "([^"]+)"/i.exec(message)?.[1];
  return undefined;
}

function constraintFromMessage(message: unknown, kind: DatabaseConstraintKind) {
  if (typeof message !== "string") return undefined;
  if (kind === "unique") return /unique constraint "([^"]+)"/i.exec(message)?.[1];
  if (kind === "foreign_key") return /foreign key constraint "([^"]+)"/i.exec(message)?.[1];
  if (kind === "check") return /check constraint "([^"]+)"/i.exec(message)?.[1];
  return undefined;
}

function textField(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

function closeOnce(close: () => void | Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= Promise.resolve()
      .then(close)
      .catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
    return pending;
  };
}
