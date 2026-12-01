import type { Database, DatabaseStatement } from "../capability/contracts.ts";

type Clause = readonly [sql: string, bindings: readonly unknown[]];
const clauseOrder = [
  "join",
  "where",
  "group by",
  "having",
  "union",
  "order by",
  "limit",
  "offset",
  "on conflict",
  "conflict where",
  "returning",
] as const;
type Section = (typeof clauseOrder)[number];
type Part = readonly [Section, string, readonly unknown[]];
type Verb = "select" | "update" | "delete" | "insert into";

export class SourceExpression {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export function fromExpression(source: string) {
  return new SourceExpression(source);
}

export function sourceText(source: string | SourceExpression) {
  if (source instanceof SourceExpression) return source.text;
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(source)) throw new Error("Invalid table identifier: " + source);
  return /[.-]/.test(source) ? '"' + source + '"' : source;
}

export class ClauseQuery {
  private readonly connection: Database | undefined;
  private readonly source: string;
  private readonly verb: Verb;
  private readonly head: Clause;
  private readonly clauses: readonly Part[];
  private readonly cte?: Clause;

  constructor(
    connection: Database | undefined,
    source: string,
    verb: Verb,
    head: Clause,
    clauses: readonly Part[] = [],
    cte?: Clause,
  ) {
    this.connection = connection;
    this.source = source;
    this.verb = verb;
    this.head = head;
    this.clauses = clauses;
    this.cte = cte;
  }
  private append(section: Section, sql: string, bindings: readonly unknown[]) {
    return new ClauseQuery(
      this.connection,
      this.source,
      this.verb,
      this.head,
      [...this.clauses, [section, sql, bindings]],
      this.cte,
    );
  }
  on(connection: Database) {
    return new ClauseQuery(connection, this.source, this.verb, this.head, this.clauses, this.cte);
  }
  withRaw(definitions: string, ...bindings: unknown[]) {
    return definitions
      ? new ClauseQuery(this.connection, this.source, this.verb, this.head, this.clauses, [
          "with " + definitions,
          bindings,
        ])
      : this;
  }
  joinRaw(join: string, ...bindings: unknown[]) {
    return join ? this.append("join", join, bindings) : this;
  }
  whereRaw(predicate: string, ...bindings: unknown[]) {
    return predicate ? this.append("where", String(predicate), bindings) : this;
  }
  groupByRaw(columns: string, ...bindings: unknown[]) {
    return this.append("group by", String(columns), bindings);
  }
  havingRaw(predicate: string, ...bindings: unknown[]) {
    return this.append("having", String(predicate), bindings);
  }
  orderByRaw(order: string, ...bindings: unknown[]) {
    return order ? this.append("order by", String(order), bindings) : this;
  }
  limitRaw(limit: string | number, ...bindings: unknown[]) {
    return this.append("limit", String(limit), bindings);
  }
  offsetRaw(offset: string | number, ...bindings: unknown[]) {
    return this.append("offset", String(offset), bindings);
  }
  onConflictRaw(conflict: string, ...bindings: unknown[]) {
    return this.append("on conflict", String(conflict), bindings);
  }
  conflictWhereRaw(predicate: string, ...bindings: unknown[]) {
    return this.append("conflict where", predicate, bindings);
  }
  returningRaw(columns: string, ...bindings: unknown[]) {
    return this.append("returning", String(columns), bindings);
  }
  unionRaw(query: string, ...bindings: unknown[]) {
    return this.append("union", "union " + query, bindings);
  }

  unionAll(query: ClauseQuery) {
    const { sql, bindings } = query.compile();
    return this.append("union", "union all " + sql, bindings);
  }
  compile() {
    const [head, params] = this.head;
    let start: string;
    if (this.verb === "select") start = "select " + head + (this.source ? " from " + this.source : "");
    else if (this.verb === "update") start = "update " + this.source + " set " + head;
    else if (this.verb === "delete") start = "delete from " + this.source;
    else start = "insert into " + this.source + " " + head;
    const clauses: Clause[] = [...(this.cte ? [this.cte] : []), [start, params]];
    for (const section of clauseOrder) {
      const parts = this.clauses.filter(([kind]) => kind === section);
      if (!parts.length) continue;
      if (section === "join" || section === "union") {
        for (const [, sql, values] of parts) clauses.push([sql, values]);
        continue;
      }
      const predicate = section === "where" || section === "having";
      const repeatable = predicate || section === "order by" || section === "group by";
      const active = repeatable ? parts : parts.slice(-1);
      const sql = active
        .map(([, text]) => (predicate && active.length > 1 ? "(" + text + ")" : text))
        .join(predicate ? " and " : ", ");
      clauses.push([
        (section === "conflict where" ? "where" : section) + " " + sql,
        active.flatMap(([, , values]) => values),
      ]);
    }
    return {
      sql: clauses.map(([sql]) => sql).join(" "),
      bindings: clauses.flatMap(([, args]) => args),
    };
  }
  statement(...bindings: unknown[]): DatabaseStatement {
    const { sql, bindings: values } = this.compile();
    if (values.length && bindings.length)
      throw new Error("Bindings must be supplied either to clauses or to the statement");
    if (!this.connection) throw new Error("A query requires a connection to execute");
    const prepared = this.connection.prepare(sql);
    return values.length || bindings.length ? prepared.bind(...values, ...bindings) : prepared;
  }
  first<T = unknown>() {
    return this.statement().first<T>();
  }
  getResult<T = unknown>() {
    return this.statement().all<T>();
  }
  async get<T = unknown>() {
    return (await this.getResult<T>()).results;
  }
  run() {
    return this.statement().run();
  }
}

export function unionAll(queries: readonly ClauseQuery[]) {
  const [first, ...rest] = queries;
  if (!first) throw new Error("Union requires a query");
  return rest.reduce((left, right) => left.unionAll(right), first);
}
