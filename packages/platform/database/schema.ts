import { splitSql } from "./split-sql.ts";
import type { Database } from "../capability/contracts.ts";
import {
  validateTable,
  validateCatalog,
  type TypedTable,
  type ColumnDefinition,
  type ColumnType,
  type TableDefinition,
} from "./definition.ts";
import { renderColumn, renderSqlSchema } from "./schema-sql.ts";
import { renderCopyRows, type CopyRows } from "./copy-rows.ts";
import { sqlIdentifier } from "./query.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

class Column<Name extends string = string, Value = unknown> {
  declare readonly field: readonly [Name, Value];
  readonly definition: Mutable<ColumnDefinition>;

  constructor(name: string, type: ColumnType, length?: number) {
    this.definition = {
      name,
      type,
      notNull: true,
      ...(length === undefined ? {} : { maxLength: length }),
    };
  }

  nullable(): Column<Name, Value | null> {
    this.definition.notNull = false;
    return this;
  }
  primary() {
    this.definition.primaryKey = true;
    return this;
  }
  ascii() {
    this.definition.charset = "ascii";
    return this;
  }
  binary() {
    this.definition.collate = "binary";
    return this;
  }
  mysqlBinary() {
    this.definition.mysqlBinary = true;
    return this;
  }
  default(value: string | number) {
    this.definition.default = value;
    return this;
  }
}

class Columns {
  private readonly fields: Column[] = [];

  protected columnName(name: string) {
    return sqlIdentifier(name);
  }

  private column<Name extends string, Value>(name: Name, type: ColumnType, length?: number) {
    const column = new Column<Name, Value>(this.columnName(name), type, length);
    this.fields.push(column);
    return column;
  }

  string<Name extends string>(name: Name, length: number) {
    return this.column<Name, string>(name, "text", length);
  }
  text<Name extends string>(name: Name) {
    return this.column<Name, string>(name, "text");
  }
  integer<Name extends string>(name: Name) {
    return this.column<Name, number>(name, "integer");
  }
  bigint<Name extends string>(name: Name) {
    return this.column<Name, number | string>(name, "bigint");
  }
  real<Name extends string>(name: Name) {
    return this.column<Name, number>(name, "real");
  }
  blob<Name extends string>(name: Name) {
    return this.column<Name, Uint8Array>(name, "blob");
  }

  protected definitions() {
    return this.fields.map((field) => ({ ...field.definition }));
  }
}

class Blueprint extends Columns {
  private readonly indexes: NonNullable<TableDefinition["indexes"]>[number][] = [];
  private readonly foreignKeys: NonNullable<TableDefinition["foreignKeys"]>[number][] = [];
  private readonly checks: NonNullable<TableDefinition["checks"]>[number][] = [];
  private primaryKey?: readonly string[];

  primary(...columns: string[]) {
    this.primaryKey = columns;
  }
  index(columns: readonly string[], name: string, where?: string) {
    this.indexes.push({ name, columns, where });
  }
  unique(columns: readonly string[], name: string, where?: string) {
    this.indexes.push({ name, columns, where, unique: true });
  }
  foreign(
    columns: readonly string[],
    name: string,
    target: string,
    references: readonly string[],
    onDelete?: "cascade" | "restrict" | "set null",
  ) {
    this.foreignKeys.push({
      name,
      columns,
      references: { table: target, columns: references },
      onDelete,
    });
  }
  check(name: string, expression: string) {
    this.checks.push({ name, expression });
  }
  build(name: string) {
    return validateTable({
      name,
      columns: this.definitions(),
      primaryKey: this.primaryKey,
      indexes: this.indexes,
      checks: this.checks,
      foreignKeys: this.foreignKeys,
    });
  }
}

export class SchemaCommand {
  readonly sql: string;
  constructor(sql: string) {
    this.sql = sql;
  }
  statements(database: Database) {
    return splitSql(this.sql).map(sql => database.prepare(sql));
  }
  statement(database: Database) {
    return database.prepare(this.sql);
  }
}

function physicalName(name: string) {
  if (!/^[a-z][a-z0-9_.-]*$/.test(name)) throw new Error("Invalid physical identifier: " + name);
  return '"' + name + '"';
}

type PhysicalIndexColumn = string | readonly [column: string, direction: "asc" | "desc"];

class PhysicalTable extends Columns {
  protected override columnName(name: string) {
    physicalName(name);
    return name;
  }
  private readonly indexes: SchemaCommand[] = [];
  private readonly tableName: string;
  constructor(tableName: string) {
    super();
    this.tableName = tableName;
  }

  index(
    name: string,
    columns: readonly PhysicalIndexColumn[],
    options: { unique?: boolean; ifNotExists?: boolean; where?: string } = {},
  ) {
    const available = new Set(this.definitions().map((c) => c.name));
    const keys = columns.map((column) => {
      const [key, direction] = typeof column === "string" ? [column] : column;
      if (!available.has(key)) throw new Error("Unknown index column: " + key);
      return sqlIdentifier(key) + (direction ? " " + direction.toUpperCase() : "");
    });
    const unique = options.unique ? "UNIQUE " : "";
    const optional = options.ifNotExists ? "IF NOT EXISTS " : "";
    const filter = options.where ? " WHERE " + options.where : "";
    this.indexes.push(
      new SchemaCommand(
        "CREATE " +
          unique +
          "INDEX " +
          optional +
          physicalName(name) +
          " ON " +
          physicalName(this.tableName) +
          " (" +
          keys.join(", ") +
          ")" +
          filter +
          ";",
      ),
    );
  }

  commands() {
    const columns = this.definitions().map((column) =>
      renderColumn({ ...column, name: physicalName(column.name) }),
    );
    return [
      new SchemaCommand("CREATE TABLE " + physicalName(this.tableName) + " (" + columns.join(", ") + ");"),
      ...this.indexes,
    ];
  }
}

type Member = Column | void;
type SchemaRow<Members extends readonly Member[]> = {
  [Field in Extract<Members[number], Column> as Field["field"][0]]: Field["field"][1];
};

function buildTable(name: string, configure: (table: Blueprint) => unknown): TableDefinition {
  const table = new Blueprint();
  configure(table);
  return table.build(name);
}

export const schema = {
  define<const Members extends readonly Member[]>(
    name: string,
    configure: (table: Blueprint) => Members,
  ): TypedTable<SchemaRow<Members>> {
    return buildTable(name, configure);
  },
  catalog(...groups: readonly (readonly TableDefinition[])[]) {
    return validateCatalog(groups.flat());
  },
  createPhysical(name: string, configure: (table: PhysicalTable) => void) {
    const table = new PhysicalTable(name);
    configure(table);
    return table.commands();
  },
  create(name: string, configure: (table: Blueprint) => void) {
    return new SchemaCommand(renderSqlSchema([buildTable(name, configure)]));
  },
  alter(name: string, configure: (table: Columns) => void) {
    const table = new Blueprint();
    configure(table);
    const definition = table.build(name);
    return new SchemaCommand(
      definition.columns
        .map((column) => "ALTER TABLE " + definition.name + " ADD COLUMN " + renderColumn(column) + ";")
        .join("\n"),
    );
  },
  drop(name: string) {
    if (!/^[a-z][a-z0-9_.-]*$/.test(name)) throw new Error("Invalid table name");
    return new SchemaCommand("DROP TABLE " + (/[.-]/.test(name) ? '"' + name + '"' : name));
  },
  copy(copy: CopyRows) {
    return new SchemaCommand(renderCopyRows(copy));
  },
};
