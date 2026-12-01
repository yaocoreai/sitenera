import type { Database } from "@platform/capability/contracts.ts";

export type DatabaseConstraintKind = "unique" | "foreign_key" | "not_null" | "check";

export class DatabaseConstraintError extends Error {
  readonly kind: DatabaseConstraintKind;
  readonly table?: string;
  readonly columns: readonly string[];
  readonly constraint?: string;

  constructor(
    kind: DatabaseConstraintKind,
    table?: string,
    columns: readonly string[] = [],
    constraint?: string,
    cause?: unknown,
  ) {
    super(
      `Database ${kind.replace("_", " ")} constraint failed`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "DatabaseConstraintError";
    this.kind = kind;
    if (table !== undefined) this.table = table;
    this.columns = columns;
    if (constraint !== undefined) this.constraint = constraint;
  }
}

export function isDatabaseConstraintError(
  error: unknown,
  kind: DatabaseConstraintKind,
  table?: string,
): error is DatabaseConstraintError {
  return (
    error instanceof DatabaseConstraintError &&
    error.kind === kind &&
    (table === undefined || error.table === table)
  );
}

export async function retryMysqlDeadlock<T>(database: Pick<Database, "dialect">, operation: () => Promise<T>): Promise<T> {
  if (database.dialect !== "mysql") return operation();
  for (let retry = 0; ; retry += 1) {
    try {
      return await operation();
    } catch (error) {
      if (retry >= 4 ||
        !(error && typeof error === "object" && "code" in error && error.code === "ER_LOCK_DEADLOCK")) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, (1 + Math.random()) * 5 * 2 ** retry));
    }
  }
}
