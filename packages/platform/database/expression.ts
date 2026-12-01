import type { SqlDialect } from "./query.ts";

export type ExpressionContext = {
  name: (name: string) => string;
  bind: (value: unknown) => string;
  dialect: SqlDialect;
};

export class Expression {
  readonly render: (context: ExpressionContext) => string;

  constructor(render: (context: ExpressionContext) => string) {
    this.render = render;
  }
}

function render(value: unknown, context: ExpressionContext): string {
  return value instanceof Expression ? value.render(context) : context.bind(value);
}

function binary(operator: string) {
  return (left: unknown, right: unknown) => new Expression(context =>
    "(" + render(left, context) + " " + operator + " " + render(right, context) + ")"
  );
}

function group(operator: string) {
  return (...terms: Expression[]) => new Expression(context => {
    if (!terms.length) throw new Error("Logical expression requires terms");
    return "(" + terms.map(term => term.render(context)).join(" " + operator + " ") + ")";
  });
}

export const expr = {
  col: (column: string) => new Expression(({name}) => column.split(".").map(name).join(".")),
  number: (value: number) => new Expression(() => {
    if (!Number.isFinite(value)) throw new Error("Expected a finite SQL literal");
    return String(value);
  }),
  binaryText: (value: unknown) => new Expression(context => {
    const operand = render(value, context);
    if (context.dialect === "mysql") return "(binary " + operand + ")";
    if (context.dialect === "postgres") return "(" + operand + '::text collate "C")';
    return "(" + operand + " collate binary)";
  }),
  eq: binary("="), ne: binary("<>"), lt: binary("<"), lte: binary("<="), gt: binary(">"), gte: binary(">="),
  same: (left: unknown, right: unknown) => new Expression(context => {
    const operator = context.dialect === "mysql" ? "<=>" : "is not distinct from";
    return "(" + render(left, context) + " " + operator + " " + render(right, context) + ")";
  }),
  add: binary("+"), subtract: binary("-"), all: group("and"), any: group("or"),
  isNull: (value: unknown) => new Expression(context => {
    const operand = render(value, context);
    return "(" + (context.dialect === "postgres" && !(value instanceof Expression) ? operand + "::text" : operand) + " is null)";
  }),
  not: (value: Expression) => new Expression(context => "(not " + value.render(context) + ")"),
  in: (value: Expression, items: readonly unknown[]) => new Expression(context =>
    items.length ? "(" + value.render(context) + " in (" + items.map(item => render(item, context)).join(", ") + "))" : "(1=0)"
  ),
  choose: (when: Expression, yes: unknown, no: unknown) => new Expression(context =>
    "(case when " + when.render(context) + " then " + render(yes, context) + " else " + render(no, context) + " end)"
  ),
  length: (value: unknown) => new Expression(context => "length(" + render(value, context) + ")"),
  substring: (value: unknown, start: unknown, length: unknown) => new Expression(context =>
    "substr(" + [value, start, length].map(item => render(item, context)).join(", ") + ")"
  ),
  coalesce: (...values: unknown[]) => new Expression(context =>
    "coalesce(" + values.map(value => render(value, context)).join(", ") + ")"
  ),
  aggregate: (fn: "count" | "sum" | "max" | "min", value?: Expression) => new Expression(context =>
    fn + "(" + (value ? value.render(context) : "*") + ")"
  ),
};

export function increment(column: string, amount: unknown = 1) {
  return expr.add(expr.col(column), amount);
}
