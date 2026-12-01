import { compileQuery } from "./query.ts";
import type { Database, DatabaseResult, DatabaseStatement } from "@platform/capability/contracts.ts";
import { detailText, log } from "@platform/log/index.ts";
import {
  DatabaseConstraintError,
  type DatabaseConstraintKind,
} from "./error.ts";
import { cachedValue } from "./bounded-cache.ts";
import { translateSqliteSubsetSqlForMysql } from "./mysql-subset-sql.ts";

const mysqlSqlCacheLimit = 1024;
const mysqlSqlCache = new Map<string, string>();
const mysqlBatchLockName = "sha2(concat('sitenera:', database(), ':', ?), 256)";

type MysqlQueryRows =
  | readonly Record<string, unknown>[]
  | Readonly<{ affectedRows?: number; info?: string }>;

type MysqlConnection = {
  query(sql: string, values?: readonly unknown[]): Promise<[MysqlQueryRows, unknown]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  destroy(): void;
  release(): void;
  connection?: { _pool?: { config?: { resetOnRelease?: boolean } } };
};

export type MysqlPool = {
  getConnection(): Promise<MysqlConnection>;
  end(): Promise<void>;
};

type MysqlPoolFactory = (config: {
  uri: string;
  dateStrings: boolean;
  charset: "utf8mb4";
  connectionLimit?: number;
}) => MysqlPool;

const constraintKinds: Readonly<Record<string, DatabaseConstraintKind>> = {
  ER_DUP_ENTRY: "unique",
  ER_DUP_ENTRY_WITH_KEY_NAME: "unique",
  ER_NO_REFERENCED_ROW: "foreign_key",
  ER_NO_REFERENCED_ROW_2: "foreign_key",
  ER_ROW_IS_REFERENCED: "foreign_key",
  ER_ROW_IS_REFERENCED_2: "foreign_key",
  ER_NO_DEFAULT_FOR_FIELD: "not_null",
  ER_BAD_NULL_ERROR: "not_null",
  ER_CHECK_CONSTRAINT_VIOLATED: "check",
};

class MysqlStatement implements DatabaseStatement {
  private readonly pool: MysqlPool;
  readonly native: boolean;
  readonly queryText: string;
  readonly values: readonly unknown[];

  constructor(pool: MysqlPool, queryText: string, values: readonly unknown[], native = false) {
    this.native = native;
    this.pool = pool;
    this.queryText = queryText;
    this.values = values;
  }

  belongsTo(pool: MysqlPool) {
    return this.pool === pool;
  }

  bind(...values: unknown[]) {
    return new MysqlStatement(this.pool, this.queryText, values.map(value => value instanceof Uint8Array ? Buffer.from(value.buffer,value.byteOffset,value.byteLength) : value), this.native);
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
    const connection = await borrowMysqlConnection(this.pool);
    let phase: MysqlPhase = "session";
    try {
      await ensureMysqlSession(connection);
      phase = "statement";
      return await querySubset(connection, this.queryText, this.values, this.native);
    } catch (error) {
      reportMysqlConnectionError(phase, error);
      throw normalizeMysqlError(error);
    } finally {
      connection.release();
    }
  }
}

export type MysqlDatabase = Database & Required<Pick<Database, "mysqlLockedBatch">> & Readonly<{ close(): Promise<void> }>;

export async function loadMysqlPool(): Promise<MysqlPoolFactory> {
  const specifier = "mysql2/promise";
  const imported = (await import(/* @vite-ignore */ specifier)) as { createPool: MysqlPoolFactory };
  return imported.createPool;
}

export function createMysqlDatabase(
  connectionString: string,
  createPool: MysqlPoolFactory,
  options: Readonly<{ max?: number }> = {},
): MysqlDatabase {
  const pool = createPool({
    uri: connectionString,
    dateStrings: true,
    charset: "utf8mb4",
    connectionLimit: options.max ?? 20,
  });
  allowMysqlExitOnIdle(pool);
  return {
    dialect: "mysql",
    prepareCompiledQuery(query) {
      const {sql,values} = compileQuery(query,"mysql");
      return new MysqlStatement(pool,sql,[],true).bind(...values);
    },
    prepare(query) {
      return new MysqlStatement(pool, query, []);
    },
    async batch(statements) {
      const bound = bindStatements(statements);
      return bound.length ? runBatch(() => bound) : [];
    },
    mysqlLockedBatch(lock, prepare, isolation) {
      return runBatch(() => bindStatements(prepare()), lock, isolation);
    },
    close: closeOnce(() => pool.end()),
  };

  function bindStatements(statements: readonly DatabaseStatement[]) {
    return statements.map((statement) => {
      if (!(statement instanceof MysqlStatement) || !statement.belongsTo(pool)) {
        throw new Error("Database batch received a statement from another adapter");
      }
      return statement;
    });
  }

  async function runBatch(prepare: () => readonly MysqlStatement[], lock?: string, isolation?: "serializable") {
    const connection = await borrowMysqlConnection(pool);
    let phase: MysqlPhase = "session";
    let discard = false;
    let lockHeld = false;
    let statementCount = 0;
    try {
      await ensureMysqlSession(connection);
      if (lock) {
        phase = "lock";
        const [rows] = await connection.query(`select get_lock(${mysqlBatchLockName}, 10) as acquired`, [lock]);
        if (!Array.isArray(rows) || rows[0]?.acquired !== 1) {
          throw new Error("MySQL batch lock was not acquired");
        }
        lockHeld = true;
      }
      phase = "begin";
      if (isolation === "serializable") {
        await connection.query("set transaction isolation level serializable");
      }
      await connection.beginTransaction();
      phase = "statement";
      const bound = prepare();
      statementCount = bound.length;
      const results: DatabaseResult[] = [];
      for (const statement of bound) {
        results.push(toBatchResult(await querySubset(connection, statement.queryText, statement.values, statement.native)));
      }
      phase = "commit";
      const commitStarted = performance.now();
      try {
        await connection.commit();
      } finally {
        reportSlowMysqlPhase("mysql-slow-commit", commitStarted, { statements: statementCount });
      }
      return results;
    } catch (error) {
      reportMysqlConnectionError(phase, error, { statements: statementCount });
      if (phase === "lock" || (phase === "begin" && isolation)) discard = true;
      if (phase === "statement" || phase === "commit") {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          discard = true;
          reportMysqlDiagnostic("mysql-rollback-failed", {
            phase,
            code: mysqlErrorCode(rollbackError) ?? "unknown",
            statements: statementCount,
          });
        }
      }
      throw normalizeMysqlError(error);
    } finally {
      if (lockHeld && !discard) {
        try {
          const [rows] = await connection.query(`select release_lock(${mysqlBatchLockName}) as released`, [lock]);
          discard = !Array.isArray(rows) || rows[0]?.released !== 1;
        } catch {
          discard = true;
        }
      }
      if (discard) connection.destroy();
      else connection.release();
    }
  }
}

async function borrowMysqlConnection(pool: MysqlPool) {
  const started = performance.now();
  try {
    return await pool.getConnection();
  } catch (error) {
    reportMysqlConnectionError("pool-acquire", error);
    throw error;
  } finally {
    reportSlowMysqlPhase("mysql-slow-pool-acquire", started);
  }
}

type MysqlPhase = "pool-acquire" | "session" | "lock" | "begin" | "statement" | "commit";

const mysqlConnectionErrorCodes = new Set([
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EHOSTUNREACH", "ENETUNREACH",
  "PROTOCOL_CONNECTION_LOST", "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR", "ER_SERVER_SHUTDOWN",
]);

function mysqlErrorCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  return typeof error.code === "string" && /^[A-Z][A-Z_0-9]{0,63}$/.test(error.code) ? error.code : undefined;
}

function reportMysqlConnectionError(phase: MysqlPhase, error: unknown, details?: object) {
  const code = mysqlErrorCode(error);
  if (!code || !mysqlConnectionErrorCodes.has(code)) return;
  reportMysqlDiagnostic("mysql-connection-error", { phase, code, ...details }, phase);
}

const mysqlLogWindows = new Map<string, { nextLogAt: number; suppressed: number }>();

function reportSlowMysqlPhase(feature: string, started: number, details?: object) {
  const durationMs = Math.round(performance.now() - started);
  if (durationMs >= 250) reportMysqlDiagnostic(feature, { durationMs, ...details });
}

function reportMysqlDiagnostic(feature: string, details: object, phase?: MysqlPhase) {
  const now = performance.now();
  const key = phase ? `${feature}:${phase}` : feature;
  const previous = mysqlLogWindows.get(key);
  if (previous && now < previous.nextLogAt) {
    previous.suppressed += 1;
    return;
  }
  mysqlLogWindows.set(key, { nextLogAt: now + 5_000, suppressed: 0 });
  log.warn({
    module: "database",
    feature,
    message: detailText({ ...details, suppressed: previous?.suppressed ?? 0 }),
  });
}

export function normalizeMysqlError(error: unknown, statement?: string): unknown {
  if (error instanceof DatabaseConstraintError) return error;
  if (!error || typeof error !== "object") return error;
  const fields = error as { code?: unknown; message?: unknown; sqlMessage?: unknown };
  const kind = constraintKinds[typeof fields.code === "string" ? fields.code : ""];
  if (!kind) return error;
  const message = typeof fields.sqlMessage === "string"
    ? fields.sqlMessage
    : typeof fields.message === "string"
      ? fields.message
      : "";
  const column = columnFromMessage(message, kind);
  // ER_BAD_NULL_ERROR reports only the column. Use the failing write in the batch.
  const target = kind === "not_null" && statement
    ? /^\s*(?:insert\s+into|update)\s+`?([a-z_][a-z0-9_]*)`?(?=\s|\()/i.exec(statement)?.[1]
    : undefined;
  const table = tableFromMessage(message, kind) ?? target;
  const constraint = constraintFromMessage(message);
  return new DatabaseConstraintError(kind, table, column ? [column] : [], constraint, error);
}

async function querySubset(
  connection: MysqlConnection,
  query: string,
  values: readonly unknown[],
  native = false,
) {
  const sql = native ? query : cachedValue(mysqlSqlCache, query, mysqlSqlCacheLimit, translateSqliteSubsetSqlForMysql);
  let rows: MysqlQueryRows;
  let fields: unknown;
  try {
    [rows, fields] = values.length
      ? await connection.query(sql, values)
      : await connection.query(sql);
  } catch (error) {
    if (isExistingIndex(query, error)) {
      return { rows: [], rowCount: 0, command: "UPDATE" as const };
    }
    throw normalizeMysqlError(error, sql);
  }
  if (Array.isArray(rows)) {
    for (const field of Array.isArray(fields) ? fields : []) {
      if (field.columnType !== 246 || field.decimals !== 0) continue;
      for (const row of rows) {
        const value = row[field.name];
        if (typeof value === "string" && Number.isSafeInteger(Number(value))) row[field.name] = Number(value);
      }
    }
    return { rows, rowCount: rows.length, command: "SELECT" as const };
  }
  const affected = "affectedRows" in rows ? rows.affectedRows ?? 0 : 0;
  // MySQL counts an updated duplicate twice. Its multi-row result reports how many
  // input records were processed, including unchanged duplicates with CLIENT_FOUND_ROWS.
  if (affected > 1 && /^\s*insert\b/i.test(sql) && /\bon duplicate key update\b/i.test(sql)) {
    const records = "info" in rows && rows.info ? /^Records:\s*(\d+)/.exec(rows.info) : null;
    if (records || affected === 2) return { rows: [], rowCount: records ? Number(records[1]) : 1, command: "UPDATE" as const };
  }
  return { rows: [], rowCount: affected, command: "UPDATE" as const };
}

const initializedSessions = new WeakSet<object>();

async function ensureMysqlSession(connection: MysqlConnection) {
  const physical = connection.connection;
  const session = physical?._pool?.config?.resetOnRelease === false ? physical : connection;
  if (initializedSessions.has(session)) return;
  await connection.query(
    "set session sql_mode = if(find_in_set('ANSI_QUOTES', @@session.sql_mode), @@session.sql_mode, " +
      "concat_ws(',', nullif(@@session.sql_mode, ''), 'ANSI_QUOTES')), group_concat_max_len = @@max_allowed_packet",
  );
  initializedSessions.add(session);
}

function isExistingIndex(query: string, error: unknown) {
  if (!/^\s*create\s+(?:unique\s+)?index\s+if\s+not\s+exists\b/i.test(query.trim())) return false;
  if (!error || typeof error !== "object") return false;
  return (error as { code?: unknown }).code === "ER_DUP_KEYNAME";
}

function toRunResult(result: { command: "SELECT" | "UPDATE"; rowCount: number }): DatabaseResult {
  if (result.command === "SELECT") return { success: true, rowsWritten: 0 };
  return { success: true, rowsWritten: result.rowCount };
}

function toBatchResult(result: {
  command: "SELECT" | "UPDATE";
  rows: readonly Record<string, unknown>[];
  rowCount: number;
}): DatabaseResult {
  if (result.command === "SELECT") {
    return { success: true, results: [...result.rows], rowsRead: result.rows.length };
  }
  return { success: true, rowsWritten: result.rowCount };
}

function columnFromMessage(message: string, kind: DatabaseConstraintKind) {
  if (kind === "not_null") return /(?:column|field) '([^']+)'/i.exec(message)?.[1];
  const key = /for key '([^']+)'/i.exec(message)?.[1];
  const qualified = key?.split(".").filter(Boolean) ?? [];
  return qualified.length > 1 ? qualified.at(-1) : undefined;
}

function tableFromMessage(message: string, kind: DatabaseConstraintKind) {
  if (kind === "foreign_key") return /`[^`]+`\.`([^`]+)`/.exec(message)?.[1];
  const key = /for key '([^']+)'/i.exec(message)?.[1];
  const qualified = key?.split(".").filter(Boolean) ?? [];
  return qualified.length > 1 ? qualified[0] : undefined;
}

function constraintFromMessage(message: string) {
  return /constraint '([^']+)'/i.exec(message)?.[1];
}

function allowMysqlExitOnIdle(pool: MysqlPool) {
  const events = pool as MysqlPool & {
    on?(
      event: "acquire" | "connection" | "release",
      listener: (connection: { stream?: { ref?: () => void; unref?: () => void } }) => void,
    ): void;
  };
  if (!events.on) return;
  const unref = (connection: { stream?: { unref?: () => void } }) => {
    connection.stream?.unref?.();
  };
  const ref = (connection: { stream?: { ref?: () => void } }) => {
    connection.stream?.ref?.();
  };
  events.on("connection", unref);
  events.on("acquire", ref);
  events.on("release", unref);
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
