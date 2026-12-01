import type { ColumnDefinition, IndexDefinition, TableDefinition } from "./definition.ts";

const mysqlIndexMaxBytes = 3_072;

export function renderSqlSchema(tables: readonly TableDefinition[]): string {
  const statements = tables.flatMap((table) => {
    assertMysqlIndexBudget(table);
    const columnNames = new Set(table.columns.map((column) => column.name));
    let partialCount = 0;
    const generated = (table.indexes ?? []).flatMap((index) => {
      if (!partialUniqueColumns(index)) return [];
      const ordinal = partialCount;
      partialCount += 1;
      return index.columns.map((column) => {
        const name = `u${ordinal}_${column}`;
        if (columnNames.has(name) || name.length > 64) {
          throw new Error(`Partial unique index cannot become a column: ${table.name}.${name}`);
        }
        columnNames.add(name);
        const source = table.columns.find((item) => item.name === column);
        return `  ${name} ${renderStoredType(source)} GENERATED ALWAYS AS (case when ${index.where} then ${column} else null end) STORED`;
      });
    });
    return [
      `CREATE TABLE ${table.name} (\n${[
        ...table.columns.map((column) => `  ${renderColumn(column)}`),
        ...generated,
        ...(table.primaryKey ? [`  PRIMARY KEY (${table.primaryKey.join(", ")})`] : []),
        ...(table.foreignKeys ?? []).filter((key) => key.references.table === table.name && !(table.primaryKey && sameColumns(table.primaryKey, key.references.columns)) && !table.columns.some((column) => column.primaryKey && sameColumns([column.name], key.references.columns))).map((key) => {
          const unique = (table.indexes ?? []).find((index) => index.unique && !index.where && sameColumns(index.columns, key.references.columns));
          if (!unique) throw new Error(`Self-referencing foreign key requires a unique target: ${table.name}.${key.name}`);
          return `  UNIQUE (${unique.columns.join(", ")})`;
        }),
        ...(table.foreignKeys ?? []).map(
          (key) =>
            `  CONSTRAINT ${key.name} FOREIGN KEY (${key.columns.join(", ")}) REFERENCES ${key.references.table} (${key.references.columns.join(", ")})${key.onDelete ? ` ON DELETE ${key.onDelete.toUpperCase()}` : ""}`,
        ),
        ...(table.checks ?? []).map(
          (check) => `  CONSTRAINT ${check.name} CHECK (${check.expression})`,
        ),
      ].join(",\n")}\n);`,
      ...(table.indexes ?? []).map((index) =>
        renderIndex(table.name, index, partialOrdinal(table.indexes ?? [], index)),
      ),
    ];
  });
  return `${statements.join("\n\n")}\n`;
}

function sameColumns(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function renderIndex(table: string, index: IndexDefinition, ordinal: number | undefined) {
  if (ordinal !== undefined) {
    const columns = index.columns.map((column) => `u${ordinal}_${column}`).join(", ");
    return `CREATE UNIQUE INDEX ${index.name} ON ${table} (${columns});`;
  }
  const where = index.where && !isNullDistinctPredicate(index) ? ` WHERE ${index.where}` : "";
  return `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${index.name} ON ${table} (${index.columns.join(", ")})${where};`;
}

function partialOrdinal(indexes: readonly IndexDefinition[], index: IndexDefinition) {
  if (!partialUniqueColumns(index)) return undefined;
  let ordinal = 0;
  for (const candidate of indexes) {
    if (candidate === index) return ordinal;
    if (partialUniqueColumns(candidate)) ordinal += 1;
  }
  return undefined;
}

function partialUniqueColumns(index: IndexDefinition) {
  return Boolean(index.unique && index.where && !isNullDistinctPredicate(index));
}

function isNullDistinctPredicate(index: IndexDefinition) {
  if (!index.unique || !index.where) return false;
  const columns = new Set(index.columns);
  return index.where.split(/\s+and\s+/i).every((part) => {
    const column = /^([a-z_][a-z0-9_]*) is not null$/i.exec(part.trim())?.[1];
    return column !== undefined && columns.has(column);
  });
}

export function renderColumn(column: ColumnDefinition) {
  return [
    column.name,
    renderStoredType(column),
    column.primaryKey && "PRIMARY KEY",
    column.notNull && "NOT NULL",
    column.collate === "binary" && "COLLATE BINARY",
    column.default !== undefined && `DEFAULT ${renderDefault(column.default)}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function renderStoredType(column: ColumnDefinition | undefined) {
  if (column?.type === "text" && column.maxLength) {
    const attributes = column.charset === "ascii" ? " /* ascii */" : column.mysqlBinary ? " /* mysql binary */" : "";
    return `VARCHAR(${column.maxLength})${attributes}`;
  }
  return (column?.type ?? "text").toUpperCase();
}

function assertMysqlIndexBudget(table: TableDefinition) {
  const columns = new Map(table.columns.map((column) => [column.name, column]));
  const groups: Array<{ name: string; columns: readonly string[] }> = [];
  const inline = table.columns.filter((column) => column.primaryKey).map((column) => column.name);
  if (inline.length) groups.push({ name: "primary key", columns: inline });
  if (table.primaryKey?.length) groups.push({ name: "primary key", columns: table.primaryKey });
  for (const index of table.indexes ?? []) groups.push(index);
  for (const key of table.foreignKeys ?? []) groups.push(key);
  for (const group of groups) {
    const bytes = group.columns.reduce((total, name) => {
      const column = columns.get(name);
      if (!column) throw new Error(`Missing indexed column: ${table.name}.${name}`);
      return total + mysqlColumnBytes(table.name, column);
    }, 0);
    if (bytes > mysqlIndexMaxBytes) {
      throw new Error(`MySQL index exceeds 3072 bytes: ${table.name}.${group.name}`);
    }
  }
}

function mysqlColumnBytes(table: string, column: ColumnDefinition) {
  if (column.type === "integer" || column.type === "bigint" || column.type === "real") return 8;
  if (column.type === "text" && column.maxLength) {
    return column.maxLength * (column.charset === "ascii" ? 1 : 4);
  }
  throw new Error(`Indexed text column needs maxLength: ${table}.${column.name}`);
}

function renderDefault(value: string | number) {
  return typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
}
