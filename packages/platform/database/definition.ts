export type ColumnType = "text" | "integer" | "bigint" | "real" | "blob";

export type ColumnDefinition = Readonly<{
  name: string;
  type: ColumnType;
  primaryKey?: boolean;
  notNull?: boolean;
  default?: string | number;
  collate?: "binary";
  maxLength?: number;
  charset?: "ascii";
  mysqlBinary?: true;
}>;

export type IndexDefinition = Readonly<{
  name: string;
  columns: readonly string[];
  unique?: boolean;
  where?: string;
}>;

export type ForeignKeyDefinition = Readonly<{
  name: string;
  columns: readonly string[];
  references: Readonly<{ table: string; columns: readonly string[] }>;
  onDelete?: "cascade" | "restrict" | "set null";
}>;

export type CheckDefinition = Readonly<{
  name: string;
  expression: string;
}>;

export type TableDefinition = Readonly<{
  name: string;
  columns: readonly ColumnDefinition[];
  indexes?: readonly IndexDefinition[];
  primaryKey?: readonly string[];
  foreignKeys?: readonly ForeignKeyDefinition[];
  checks?: readonly CheckDefinition[];
}>;

declare const rowType: unique symbol;
export type TypedTable<Row> = TableDefinition & { readonly [rowType]?: Row };
export type TableRow<T> = T extends TypedTable<infer Row> ? Row : never;

export function validateTable(definition: TableDefinition): TableDefinition {
  if (!/^[a-z][a-z0-9_]*$/.test(definition.name)) {
    throw new Error(`Invalid table name: ${definition.name}`);
  }
  if (!definition.columns.length) throw new Error(`Table requires columns: ${definition.name}`);
  const columns = new Set<string>();
  for (const column of definition.columns) {
    if (!/^[a-z][a-z0-9_]*$/.test(column.name)) {
      throw new Error(`Invalid column name: ${definition.name}.${column.name}`);
    }
    if (columns.has(column.name)) {
      throw new Error(`Duplicate column: ${definition.name}.${column.name}`);
    }
    if (
      column.maxLength !== undefined &&
      (column.type !== "text" ||
        !Number.isSafeInteger(column.maxLength) ||
        column.maxLength < 1 ||
        column.maxLength > 16_383)
    ) {
      throw new Error(`Invalid text length: ${definition.name}.${column.name}`);
    }
    if (column.charset !== undefined && (column.charset !== "ascii" || !column.maxLength)) {
      throw new Error(`Invalid column charset: ${definition.name}.${column.name}`);
    }
    if (column.mysqlBinary && (!column.maxLength || column.charset || column.collate)) {
      throw new Error(`Invalid MySQL binary collation: ${definition.name}.${column.name}`);
    }
    columns.add(column.name);
  }
  const indexes = new Set<string>();
  for (const index of definition.indexes ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(index.name) || indexes.has(index.name) || index.name === definition.name) {
      throw new Error(`Invalid or duplicate index: ${definition.name}.${index.name}`);
    }
    if (!index.name.startsWith(`${definition.name}_`)) {
      throw new Error(`Index name must start with the table name: ${definition.name}.${index.name}`);
    }
    if (!index.name.endsWith("_idx")) {
      throw new Error(`Index name must end with _idx: ${definition.name}.${index.name}`);
    }
    if (!index.columns.length || index.columns.some((column) => !columns.has(column))) {
      throw new Error(`Invalid index columns: ${definition.name}.${index.name}`);
    }
    if (index.where !== undefined && (!index.where.trim() || /;|--|\/\*/.test(index.where))) {
      throw new Error(`Invalid index predicate: ${definition.name}.${index.name}`);
    }
    indexes.add(index.name);
  }
  const inlinePrimaryKeys = definition.columns.filter((column) => column.primaryKey);
  if (inlinePrimaryKeys.length > 1 || (inlinePrimaryKeys.length > 0 && definition.primaryKey?.length)) {
    throw new Error(`Table has more than one primary key: ${definition.name}`);
  }
  if (definition.primaryKey) {
    assertColumns(definition.name, "primary key", definition.primaryKey, columns);
  }
  const constraints = new Set<string>();
  for (const foreignKey of definition.foreignKeys ?? []) {
    assertConstraintName(definition.name, foreignKey.name, constraints);
    if (!foreignKey.name.endsWith("_fk")) {
      throw new Error(`Foreign key name must end with _fk: ${definition.name}.${foreignKey.name}`);
    }
    assertColumns(definition.name, foreignKey.name, foreignKey.columns, columns);
    if (
      foreignKey.columns.length !== foreignKey.references.columns.length ||
      !isIdentifier(foreignKey.references.table) ||
      foreignKey.references.columns.some((column) => !isIdentifier(column))
    ) {
      throw new Error(`Invalid foreign key: ${definition.name}.${foreignKey.name}`);
    }
  }
  for (const check of definition.checks ?? []) {
    assertConstraintName(definition.name, check.name, constraints);
    if (!check.name.endsWith("_check")) {
      throw new Error(`Check name must end with _check: ${definition.name}.${check.name}`);
    }
    if (!check.expression.trim() || /;|--|\/\*/.test(check.expression)) {
      throw new Error(`Invalid check: ${definition.name}.${check.name}`);
    }
  }
  return Object.freeze(definition);
}

export function validateCatalog(tables: readonly TableDefinition[]): readonly TableDefinition[] {
  const tableNames = new Set<string>();
  for (const table of tables) {
    if (tableNames.has(table.name)) throw new Error(`Duplicate table: ${table.name}`);
    tableNames.add(table.name);
  }
  const indexNames = new Set<string>();
  for (const table of tables) {
    for (const index of table.indexes ?? []) {
      if (tableNames.has(index.name) || indexNames.has(index.name)) {
        throw new Error(`Duplicate index: ${index.name}`);
      }
      indexNames.add(index.name);
    }
  }
  return Object.freeze([...tables]);
}

function isIdentifier(value: string) {
  return /^[a-z][a-z0-9_]*$/.test(value);
}

function assertColumns(
  table: string,
  constraint: string,
  values: readonly string[],
  columns: ReadonlySet<string>,
) {
  if (!values.length || values.some((column) => !columns.has(column))) {
    throw new Error(`Invalid ${constraint} columns: ${table}`);
  }
}

function assertConstraintName(table: string, name: string, names: Set<string>) {
  if (!isIdentifier(name) || names.has(name)) {
    throw new Error(`Invalid or duplicate constraint: ${table}.${name}`);
  }
  if (!name.startsWith(`${table}_`)) {
    throw new Error(`Constraint name must start with the table name: ${table}.${name}`);
  }
  names.add(name);
}
