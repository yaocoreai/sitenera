import { ClauseQuery, SourceExpression, sourceText } from "./clauses.ts";
import type { Database } from "../capability/contracts.ts";
import type { TableDefinition, TableRow } from "./definition.ts";
import { expr, type Expression } from "./expression.ts";
import {
  existsQuery,
  renderDatabaseFilter,
  renderDatabaseOrder,
  inQuery,
  prepareCompiledQuery,
  scalarQuery,
  type DatabaseComparison,
  type DatabaseCondition,
  type DatabaseOrder,
  type DatabaseQuery,
} from "./query.ts";

type Select = Extract<DatabaseQuery, { kind: "select" }>;
type Write = Exclude<DatabaseQuery, Select>;
type Fields = Readonly<Record<string, unknown>>;
type Operator = "=" | "!=" | "<>" | ">" | ">=" | "<" | "<=" | "like";
const operators: Record<Operator, DatabaseComparison> = {
  "=": "eq",
  "!=": "ne",
  "<>": "ne",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
  like: "like",
};

export class WriteCommand {
  readonly query: Write;
  private readonly connection?: Database;

  constructor(query: Write, connection?: Database) {
    this.query = query;
    this.connection = connection;
  }
  statement() {
    if (!this.connection) throw new Error("A migration command requires an executor");
    return prepareCompiledQuery(this.connection, this.query);
  }
  run() {
    return this.statement().run();
  }
}

export class TableQuery<Row extends Fields, Selected = Row> {
  private readonly connection?: Database;
  private readonly query: Select;

  private readonly sourceExpression: boolean;
  constructor(query: Select, connection?: Database, sourceExpression = false) {
    this.query = query;
    this.connection = connection;
    this.sourceExpression = sourceExpression;
  }
  private clause(
    verb: "select" | "update" | "delete" | "insert into",
    head: string,
    bindings: readonly unknown[],
  ) {
    const source =
      (this.sourceExpression ? this.query.table : sourceText(this.query.table)) +
      (this.query.alias ? " " + sourceText(this.query.alias) : "");
    const query = this.query;
    if (
      query.joins?.length ||
      query.project ||
      query.groupBy?.length ||
      query.afterKey?.length ||
      query.orderExpressions?.length ||
      query.count ||
      query.columns
    ) {
      throw new Error("Choose the projection and joins after selecting the query builder mode");
    }
    let result = new ClauseQuery(this.connection, source, verb, [
      query.distinct ? "distinct " + head : head,
      bindings,
    ]);
    if (query.where?.length) {
      const filter = renderDatabaseFilter(query.where);
      result = result.whereRaw(filter.sql, ...filter.values);
    }
    if (query.predicate) {
      const values: unknown[] = [];
      const predicate = query.predicate.render({
        dialect: "sqlite",
        name: sourceText,
        bind(value) {
          values.push(value);
          return "?";
        },
      });
      result = result.whereRaw(predicate, ...values);
    }
    if (query.orderBy?.length) result = result.orderByRaw(renderDatabaseOrder(query.orderBy));
    if (query.limit !== undefined) result = result.limitRaw("?", query.limit);
    if (query.offset !== undefined) result = result.offsetRaw("?", query.offset);
    return result;
  }
  selectRaw(columns: string, ...bindings: unknown[]) {
    return this.clause("select", columns, bindings);
  }
  updateRaw(assignments: string, ...bindings: unknown[]) {
    return this.clause("update", assignments, bindings);
  }
  deleteFrom() {
    return this.clause("delete", "", []);
  }
  insertValues(columns: readonly string[], values: string, ...bindings: unknown[]) {
    return this.clause(
      "insert into",
      "(" + columns.map(sourceText).join(",") + ") values " + values,
      bindings,
    );
  }
  insertUsing(columns: readonly string[], query: string, ...bindings: unknown[]) {
    return this.clause("insert into", "(" + columns.map(sourceText).join(",") + ") " + query, bindings);
  }
  private next<Result = Selected>(change: Partial<Select>): TableQuery<Row, Result> {
    return new TableQuery({ ...this.query, ...change }, this.connection, this.sourceExpression);
  }
  select<K extends keyof Row & string>(...columns: K[]) {
    if (!columns.length) throw new Error("columns must not be empty");
    return this.next<Pick<Row, K>>({ columns });
  }
  project(...project: NonNullable<Select["project"]>) {
    return this.next({ project });
  }
  as(alias: string) {
    return this.next({ alias });
  }
  distinct() {
    return this.next({ distinct: true });
  }
  count(alias = "total") {
    return this.next({ count: alias });
  }
  groupBy(...groupBy: Expression[]) {
    return this.next({ groupBy });
  }
  join(table: string | Expression, alias: string | undefined, on: Expression, type?: "inner" | "left") {
    return this.next({
      joins: [...(this.query.joins ?? []), { table, alias, on, type }],
    });
  }
  where(predicate: Expression): TableQuery<Row, Selected>;
  where<K extends keyof Row & string>(column: K, value: Row[K]): TableQuery<Row, Selected>;
  where<K extends keyof Row & string>(
    column: K,
    operator: Operator,
    value: Row[K],
  ): TableQuery<Row, Selected>;
  where(column: string | Expression, operator?: unknown, value?: unknown) {
    if (typeof column !== "string") {
      return this.next({
        predicate: this.query.predicate ? expr.all(this.query.predicate, column) : column,
      });
    }
    const op = arguments.length === 2 ? "eq" : operators[operator as Operator];
    if (!op) throw new Error("Invalid comparison operator");
    return this.conditions([{ column, op, value: arguments.length === 2 ? operator : value }]);
  }
  whereBinary<K extends keyof Row & string>(column: K, value: Row[K]): TableQuery<Row, Selected>;
  whereBinary<K extends keyof Row & string>(column: K, operator: Operator, value: Row[K]): TableQuery<Row, Selected>;
  whereBinary(column: string, operator: unknown, value?: unknown) {
    const op = arguments.length === 2 ? "eq" : operators[operator as Operator];
    if (!op) throw new Error("Invalid comparison operator");
    return this.conditions([{ column, op, binary: true, value: arguments.length === 2 ? operator : value }]);
  }
  whereIn<K extends keyof Row & string>(column: K, values: readonly Row[K][]) {
    return this.conditions([{ column, op: "in", values }]);
  }
  whereNull(column: keyof Row & string) {
    return this.conditions([{ column, op: "null" }]);
  }
  whereNotNull(column: keyof Row & string) {
    return this.conditions([{ column, op: "not_null" }]);
  }
  private conditions(where: readonly DatabaseCondition[] = []) {
    return this.next({ where: [...(this.query.where ?? []), ...where] });
  }
  orderBy(column: keyof Row & string, direction: "asc" | "desc" = "asc") {
    return this.orders([{ column, direction }]);
  }
  private orders(order: readonly DatabaseOrder[] = []) {
    return this.next({ orderBy: [...(this.query.orderBy ?? []), ...order] });
  }
  orderByExpression(expression: Expression, direction?: "asc" | "desc") {
    return this.next({
      orderExpressions: [...(this.query.orderExpressions ?? []), { expression, direction }],
    });
  }
  limit(limit: number | undefined) {
    return this.next({ limit });
  }
  afterKey(afterKey: Select["afterKey"]) {
    return this.next({ afterKey });
  }
  offset(offset: number | undefined) {
    return this.next({ offset });
  }
  insert(fields: Partial<{ [K in keyof Row]: Row[K] | Expression }> | readonly Fields[]) {
    return new WriteCommand(
      Array.isArray(fields)
        ? { kind: "insertMany", table: this.query.table, rows: fields }
        : { kind: "insert", table: this.query.table, fields: fields as Fields },
      this.connection,
    );
  }
  insertFrom<Source extends Fields, Result>(
    columns: readonly (keyof Row & string)[],
    source: TableQuery<Source, Result>,
  ) {
    if (!columns.length) throw new Error("Insert requires columns");
    return new WriteCommand({ kind: "insertFrom", table: this.query.table, columns, source: source.query }, this.connection);
  }
  update(fields: Partial<{ [K in keyof Row]: Row[K] | Expression }>) {
    return new WriteCommand(
      {
        kind: "update",
        table: this.query.table,
        where: this.query.where ?? [],
        predicate: this.query.predicate,
        fields,
      },
      this.connection,
    );
  }
  delete() {
    return new WriteCommand(
      {
        kind: "delete",
        table: this.query.table,
        where: this.query.where ?? [],
        predicate: this.query.predicate,
      },
      this.connection,
    );
  }
  exists() {
    return existsQuery(this.query);
  }
  scalar() {
    return scalarQuery(this.query);
  }
  contains(column: Expression) {
    return inQuery(column, this.query);
  }
  statement() {
    if (!this.connection) throw new Error("A select query requires a connection");
    return prepareCompiledQuery(this.connection, this.query);
  }
  async paginate<T = Selected>(page = 1, pageSize = 20) {
    if (!Number.isSafeInteger(page) || page < 1) throw new Error("page must be a positive integer");
    if (!Number.isSafeInteger(pageSize) || pageSize < 1)
      throw new Error("pageSize must be a positive integer");
    if (!this.connection) throw new Error("Pagination requires a connection");
    const [counted, listed] = await this.connection.batch([
      this.next({ pageTotal: true }).statement(),
      this.limit(pageSize)
        .offset((page - 1) * pageSize)
        .statement(),
    ]);
    const value = (counted?.results?.[0] as { total?: unknown } | undefined)?.total;
    const total = typeof value === "bigint" || typeof value === "string" ? Number(value) : value;
    if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0)
      throw new Error("Page query did not return a total");
    if (!Array.isArray(listed?.results)) throw new Error("Page query did not return items");
    return { items: listed.results as T[], total, page, pageSize, pageCount: Math.ceil(total / pageSize) };
  }
  first<T = Selected>() {
    return this.statement().first<T>();
  }
  getResult<T = Selected>() {
    return this.statement().all<T>();
  }
  async get<T = Selected>() {
    return (await this.getResult<T>()).results;
  }
}

type TableSource = string | TableDefinition | SourceExpression;
type SourceRow<T> = T extends TableDefinition ? TableRow<T> extends Fields ? TableRow<T> : Fields : Fields;

export function orm(connection?: Database) {
  function table(): { selectRaw(columns: string, ...bindings: unknown[]): ClauseQuery };
  function table<T extends TableSource>(source: T): TableQuery<SourceRow<T>>;
  function table<T extends TableSource>(source?: T) {
    if (source === undefined) {
      return { selectRaw(columns: string, ...bindings: unknown[]) {
        return new ClauseQuery(connection, "", "select", [columns, bindings]);
      } };
    }
    const name = typeof source === "string" ? source : source instanceof SourceExpression ? source.text : source.name;
    return new TableQuery<SourceRow<T>>({ kind: "select", table: name }, connection, source instanceof SourceExpression);
  }
  return { table };
}

export const db = orm();
