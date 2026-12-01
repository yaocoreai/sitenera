import { expr, type ExpressionContext } from "./expression.ts";

type FieldType = "boolean" | "integer" | "number";

export function jsonRecord<K extends string>(
  context: ExpressionContext, column: string, alias: string, fields: Record<K, FieldType>,
) {
  const { dialect, name } = context;
  const doc = expr.col(column).render(context);
  const qualifier = name(alias);
  const keys = Object.keys(fields) as K[];
  for (const key of keys) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new Error("Invalid JSON field: " + key);
  }
  const field = (key: K) => {
    if (dialect === "sqlite") return `json_extract(${doc}, '$.${key}')`;
    const column = qualifier + "." + name(key);
    return dialect === "postgres" && fields[key] === "boolean"
      ? `cast(${column} as integer)` : column;
  };
  let join = "";
  if (dialect === "postgres") {
    const types = { boolean: "boolean", integer: "bigint", number: "double precision" };
    const columns = keys.map(key => name(key) + " " + types[fields[key]]);
    join = `left join json_to_record(cast(nullif(btrim(${doc}, E' \\t\\r\\n'),'null') as json)) as ${qualifier}(${columns.join(",")}) on true`;
  } else if (dialect === "mysql") {
    const columns = keys.map(key => `${name(key)} ${fields[key] === "number" ? "double" : "bigint"} path '$.${key}'`);
    join = `left join json_table(${doc}, '$' columns(${columns.join(",")})) ${qualifier} on true`;
  }
  return { field, join };
}

export function jsonTextArray(context: ExpressionContext, column: string, key: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new Error("Invalid JSON field: " + key);
  const doc = expr.col(column).render(context);
  switch (context.dialect) {
    case "postgres":
      return { source: `jsonb_array_elements_text(nullif(cast(${doc} as jsonb)->'${key}', 'null'::jsonb)) as link(value)`, value: "link.value" };
    case "mysql":
      return { source: `json_table(${doc}, '$.${key}[*]' columns(value longtext path '$')) link`, value: "cast(link.value as binary)" };
    case "sqlite":
      return { source: `json_each(json_extract(${doc}, '$.${key}')) link`, value: "link.value" };
  }
}
