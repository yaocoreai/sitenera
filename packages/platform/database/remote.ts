import { createNamedDatabases, type OpenedDatabases } from "@platform/database/named.ts";
import { compileQuery } from "@platform/database/query.ts";
import { callRemoteJson } from "@platform/remote/client.ts";
import type { BridgeCall, BridgeCallStep } from "@platform/remote/protocol.ts";
import type {
  Database,
  DatabaseResult,
  DatabaseStatement,
} from "@platform/capability/contracts.ts";

class RemoteDatabaseStatement implements DatabaseStatement {
  readonly owner: object;
  readonly assertOpen: () => void;
  readonly environment: Readonly<Record<string, unknown>>;
  readonly dbName: string;
  readonly sql: string;
  readonly params: readonly unknown[];

  constructor(
    owner: object,
    assertOpen: () => void,
    environment: Readonly<Record<string, unknown>>,
    dbName: string,
    sql: string,
    params: readonly unknown[],
  ) {
    this.owner = owner;
    this.assertOpen = assertOpen;
    this.environment = environment;
    this.dbName = dbName;
    this.sql = sql;
    this.params = params;
  }

  belongsTo(owner: object): boolean {
    return this.owner === owner;
  }

  bind(...values: unknown[]): DatabaseStatement {
    return new RemoteDatabaseStatement(
      this.owner,
      this.assertOpen,
      this.environment,
      this.dbName,
      this.sql,
      values,
    );
  }

  async first<T = unknown>(): Promise<T | null> {
    this.assertOpen();
    const row = await callRemoteJson<T | null>(
      this.environment,
      databaseCall(this.dbName, this.sql, this.params, "first"),
    );
    return row ?? null;
  }

  async all<T = unknown>(): Promise<Readonly<{ results: T[] }>> {
    this.assertOpen();
    const response = await callRemoteJson<{ results: T[] }>(
      this.environment,
      databaseCall(this.dbName, this.sql, this.params, "all"),
    );
    return { results: [...(response.results ?? [])] };
  }

  async run(): Promise<DatabaseResult> {
    this.assertOpen();
    return callRemoteJson<DatabaseResult>(
      this.environment,
      databaseCall(this.dbName, this.sql, this.params, "run"),
    );
  }
}

export function createRemoteDatabaseInstance(
  environment: Readonly<Record<string, unknown>>,
  dbName = "default",
): Database {
  const owner = {};
  let closed = false;
  const assertOpen = () => {
    if (closed) {
      throw new TypeError("The database connection is not open");
    }
  };
  return {
    prepare(query: string) {
      return new RemoteDatabaseStatement(
        owner,
        assertOpen,
        environment,
        dbName,
        query,
        [],
      );
    },
    async batch(statements: readonly DatabaseStatement[]) {
      assertOpen();
      if (statements.length === 0) return [];
      const payloadStatements = statements.map((stmt) => {
        if (
          !(stmt instanceof RemoteDatabaseStatement) ||
          !stmt.belongsTo(owner)
        ) {
          throw new Error(
            "Database batch received a statement from another adapter",
          );
        }
        return { sql: stmt.sql, params: stmt.params };
      });
      return callRemoteJson<readonly DatabaseResult[]>(environment, {
        capability: "database",
        steps: databaseSteps(dbName, [
          { method: "batch", args: [payloadStatements] },
        ]),
      });
    },
    async close() {
      closed = true;
    },
  };
}

export async function openRemoteDatabase(
  environment: Readonly<Record<string, unknown>>,
): Promise<OpenedDatabases> {
  const names = await callRemoteJson<readonly string[]>(environment, {
    capability: "database",
    steps: [{ property: "names" }],
  });
  return {
    database: createRemoteDatabaseInstance(environment, "default"),
    databases: createNamedDatabases(names, (name) =>
      createRemoteDatabaseInstance(environment, name),
    ),
  };
}

export async function withRemoteDatabaseDialect(
  database: Database,
  environment: Readonly<Record<string, unknown>>,
): Promise<Database> {
  const dialect = await callRemoteJson<unknown>(environment, {
    capability: "database",
    steps: [{ property: "dialect" }],
  });
  if (dialect !== "sqlite" && dialect !== "mysql" && dialect !== "postgres") {
    throw new Error("Database dialect is unavailable for the remote endpoint");
  }
  return {
    ...database,
    dialect,
    prepareCompiledQuery(query) {
      const compiled = compileQuery(query, dialect);
      return database.prepare(compiled.sql).bind(...compiled.values);
    },
  };
}

function databaseCall(
  dbName: string,
  sql: string,
  params: readonly unknown[],
  method: "first" | "all" | "run",
): BridgeCall {
  return {
    capability: "database",
    steps: databaseSteps(dbName, [
      { method: "prepare", args: [sql] },
      { method: "bind", args: params },
      { method, args: [] },
    ]),
  };
}

function databaseSteps(
  dbName: string,
  steps: readonly BridgeCallStep[],
): readonly BridgeCallStep[] {
  if (!dbName || dbName === "default") return steps;
  return [{ method: "db", args: [dbName] }, ...steps];
}
