import { Expression, type ExpressionContext } from "./expression.ts";
import type { Database } from "@platform/capability/contracts.ts";

export type SqlDialect = "sqlite" | "postgres" | "mysql";
export type DatabaseOrder = Readonly<{ column: string; direction?: "asc" | "desc" }>;
const comparison = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like" } as const;
export type DatabaseComparison = keyof typeof comparison;
export type DatabaseCondition = { binary?: boolean } & (
  | { column: string; op: DatabaseComparison; value: unknown }
  | { column: string; op: "in"; values: readonly unknown[] }
  | { column: string; op: "null" | "not_null" }
);

type Selection = {
  alias?: string;
  distinct?: boolean;
  pageTotal?: boolean;
  joins?: readonly { table: string | Expression; alias?: string; type?: "inner" | "left"; on: Expression }[];
  project?: readonly (Expression | { expression: Expression; as: string })[];
  groupBy?: readonly Expression[];
  orderExpressions?: readonly { expression: Expression; direction?: "asc" | "desc" }[];

  columns?: readonly string[];
  count?: boolean | string;
  afterKey?: readonly { column: string; value: unknown }[];
  orderBy?: readonly DatabaseOrder[];
  limit?: number;
  offset?: number;
};
type QueryTarget = { table: string; explain?: boolean; predicate?: Expression };
type SelectQuery = QueryTarget & Selection & { kind: "select"; where?: readonly DatabaseCondition[] };
type Fields = Readonly<Record<string, unknown>>;
export type DatabaseQuery = SelectQuery | (QueryTarget & (
  | { kind: "insert"; fields: Fields }
  | { kind: "insertFrom"; columns: readonly string[]; source: SelectQuery }
  | { kind: "insertMany"; rows: readonly Fields[] }
  | { kind: "update"; fields: Fields; where: readonly DatabaseCondition[] }
  | { kind: "delete"; where: readonly DatabaseCondition[] }
));

export function sqlIdentifier(value: string) {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error("Invalid identifier: " + value);
  return value;
}
function predicates(
  conditions: readonly DatabaseCondition[],
  name: (key: string) => string,
  bind: (value: unknown) => string,
  dialect: SqlDialect = "sqlite",
) {
  return conditions
    .map((c) => {
      const identifier = name(c.column);
      const column = !c.binary
        ? identifier
        : dialect === "mysql"
          ? "binary " + identifier
          : identifier + (dialect === "postgres" ? ' collate "C"' : " collate binary");
      if (c.op === "null") return column + " is null";
      if (c.op === "not_null") return column + " is not null";
      if (c.op === "in") {
        if (!c.values.length) throw new Error("IN condition requires values: " + c.column);
        return column + " in (" + c.values.map(bind).join(", ") + ")";
      }
      if (!("value" in c) || !Object.hasOwn(comparison, c.op)) throw new Error("Invalid comparison");
      return column + " " + comparison[c.op] + " " + bind(c.value);
    })
    .join(" and ");
}
function ordering(order: readonly DatabaseOrder[], name: (key: string) => string, dialect: SqlDialect) {
  return order
    .map((item) => {
      const dir = item.direction ?? "asc";
      if (dir !== "asc" && dir !== "desc") throw new Error("Unsupported order direction: " + dir);
      const nulls = dialect === "postgres" ? (dir === "asc" ? " nulls first" : " nulls last") : "";
      return name(item.column) + " " + dir + nulls;
    })
    .join(", ");
}
export function renderDatabaseFilter(conditions: readonly DatabaseCondition[]) {
  const values: unknown[] = [];
  const sql = predicates(conditions, sqlIdentifier, (value) => {
    values.push(value);
    return "?";
  });
  return { sql, values };
}
export function renderDatabaseOrder(order: readonly DatabaseOrder[]) {
  return ordering(order, sqlIdentifier, "sqlite");
}

export function compileQuery(query: DatabaseQuery, dialect: SqlDialect) {
  const quote = dialect === "mysql" ? "`" : '"';
  const name = (identifier: string) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(identifier)) throw new Error("Invalid identifier: " + identifier);
    return quote + identifier + quote;
  };
  const values: unknown[] = [];
  const bind = (v: unknown) => {
    values.push(v);
    return dialect === "postgres" ? "$" + values.length : "?";
  };
  return { sql: renderQuery(query, { name, bind, dialect }), values };
}

function renderQuery(query: DatabaseQuery, context: ExpressionContext): string {
  const { name, bind, dialect } = context;
  const fieldValue = (value: unknown) => value instanceof Expression ? value.render(context) : bind(value);
  if (query.kind === "select" && query.pageTotal) {
    const rows = renderQuery({ ...query, explain: false, pageTotal: false, orderBy: undefined, orderExpressions: undefined, limit: undefined, offset: undefined }, context);
    const prefix = query.explain ? (dialect === "sqlite" ? "explain query plan " : "explain ") : "";
    return prefix + "select count(*) as total from (" + rows + ") as page_rows";
  }
  const table = name(query.table);
  const catalog = query.kind === "select" && query.table === "sqlite_master" && dialect !== "sqlite"
    ? "(select table_name as name, 'table' as type from information_schema.tables where table_type = 'BASE TABLE' and table_schema = " +
      (dialect === "postgres" ? "current_schema()" : "database()") + ") as " + table
    : table;
  if (query.kind === "insertFrom") {
    return "insert into " + table + " (" + query.columns.map(name).join(", ") + ") " + renderQuery(query.source, context);
  }
  let sql: string;
  if (query.kind === "insertMany") {
    const columns = Object.keys(query.rows[0] ?? {});
    if (!columns.length) throw new Error("Insert requires rows with fields");
    const rows = query.rows.map((row) => {
      if (Object.keys(row).length !== columns.length || !columns.every((column) => Object.hasOwn(row, column))) {
        throw new Error("All inserted rows must have the same columns");
      }
      return "(" + columns.map((column) => bind(row[column])).join(", ") + ")";
    });
    sql = "insert into " + table + " (" + columns.map(name).join(", ") + ") values " + rows.join(", ");
  } else if (query.kind === "insert" || query.kind === "update") {
    const fields = Object.entries(query.fields);
    if (!fields.length) throw new Error("Write requires columns");
    sql =
      query.kind === "insert"
        ? "insert into " +
          table +
          " (" +
          fields.map(([k]) => name(k)).join(", ") +
          ") values (" +
          fields.map(([, v]) => fieldValue(v)).join(", ") +
          ")"
        : "update " + table + " set " + fields.map(([k, v]) => name(k) + " = " + fieldValue(v)).join(", ");
  } else if (query.kind === "delete") sql = "delete from " + table;
  else {
    if (query.columns && !query.columns.length) throw new Error("columns must not be empty");
    const columns = query.project
      ? query.project.map(item => item instanceof Expression ? item.render(context)
        : item.expression.render(context) + " as " + name(item.as)).join(", ")
      : query.count
      ? "count(*) as " + (typeof query.count === "string" ? name(query.count) : "total")
      : (query.columns?.map((column) => (query.alias ? name(query.alias) : table) + "." + name(column)).join(", ") ?? "*");
    sql = (query.distinct ? "select distinct " : "select ") + columns + " from " + catalog;
    if (query.alias) sql += " as " + name(query.alias);
    for (const join of query.joins ?? []) {
      sql += (join.type === "left" ? " left join " : " join ") + (join.table instanceof Expression ? join.table.render(context) : name(join.table));
      if (join.alias) sql += " as " + name(join.alias);
      sql += " on " + join.on.render(context);
    }
  }
  if (query.kind === "update" || query.kind === "delete") {
    if (!query.where.length && !query.predicate) throw new Error("Write requires a condition");
  }
  const filters: string[] = [];
  if ("where" in query && query.where?.length) filters.push(predicates(query.where, name, bind, dialect));
  if (query.predicate) filters.push(query.predicate.render(context));
  if (query.kind === "select" && query.afterKey?.length) {
    const key = query.afterKey;
    const left = key.map((part) => name(part.column)).join(", ");
    const right = key.map((part) => bind(part.value)).join(", ");
    filters.push(key.length === 1 ? left + " > " + right : "(" + left + ") > (" + right + ")");
  }
  if (filters.length) sql += " where " + filters.join(" and ");
  if (query.kind === "select") {
    if (query.groupBy?.length) sql += " group by " + query.groupBy.map(item => item.render(context)).join(", ");
    const order = (query.orderExpressions ?? []).map(item => {
      const direction = item.direction ?? "asc";
      const nulls = dialect === "postgres" ? (direction === "asc" ? " nulls first" : " nulls last") : "";
      return item.expression.render(context) + " " + direction + nulls;
    });
    if (query.orderBy?.length) order.push(ordering(query.orderBy, name, dialect));
    if (order.length) sql += " order by " + order.join(", ");
    if (query.limit !== undefined) sql += " limit " + bind(query.limit);
    if (query.offset !== undefined) sql += " offset " + bind(query.offset);
  }
  if (query.explain) sql = (dialect === "sqlite" ? "explain query plan " : "explain ") + sql;
  return sql;
}

type Select = Extract<DatabaseQuery, { kind: "select" }>;

export function existsQuery(query: Select) {
  return new Expression(context => "exists (" + renderQuery(query, context) + ")");
}

export function inQuery(value: Expression, query: Select) {
  return new Expression(context => "(" + value.render(context) + " in (" + renderQuery(query, context) + "))");
}

export function scalarQuery(query: Select) {
  return new Expression(context => "(" + renderQuery(query, context) + ")");
}

export function prepareCompiledQuery(db: Database, query: DatabaseQuery) {
  if ("prepareCompiledQuery" in db && db.prepareCompiledQuery) return db.prepareCompiledQuery(query);
  const { sql, values } = compileQuery(query, "sqlite");
  return db.prepare(sql).bind(...values);
}
