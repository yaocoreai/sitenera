import { sqlIdentifier } from "./query.ts";

type Relation = Readonly<{ table: string; alias?: string }>;
type Projection = { column: string } | { literal: string | number | null } | { concat: readonly Projection[] };
export type CopyRows = Readonly<{
  into: string;
  fields: Readonly<Record<string, Projection>>;
  from: Relation;
  joins?: readonly (Relation & { on: readonly [string, string] })[];
}>;

function column(path: string) {
  return path.split(".").map(sqlIdentifier).join(".");
}

function relation(source: Relation) {
  return [sqlIdentifier(source.table), ...(source.alias ? [sqlIdentifier(source.alias)] : [])].join(" ");
}

function projection(value: Projection): string {
  if ("column" in value) return column(value.column);
  if ("concat" in value) {
    if (!value.concat.length) throw new Error("Concatenation requires operands");
    return value.concat.map(projection).join(" || ");
  }
  if (value.literal === null) return "NULL";
  if (typeof value.literal === "number" && Number.isFinite(value.literal)) return String(value.literal);
  if (typeof value.literal !== "string") throw new TypeError("Invalid migration literal");
  return "'" + value.literal.replaceAll("'", "''") + "'";
}

export function renderCopyRows(copy: CopyRows): string {
  const entries = Object.entries(copy.fields);
  if (!entries.length) throw new Error("Copy requires destination fields");
  const lines = ["SELECT"];
  for (const [i, [, value]] of entries.entries()) {
    const expression = projection(value) + (i === entries.length - 1 ? "" : ",");
    if (i && lines.at(-1)!.length + expression.length + 1 > 100) lines.push("       " + expression);
    else lines[lines.length - 1] += " " + expression;
  }
  return [
    "INSERT INTO " + sqlIdentifier(copy.into) + " (" + entries.map(([key]) => sqlIdentifier(key)).join(", ") + ")",
    ...lines,
    "FROM " + relation(copy.from),
    ...(copy.joins ?? []).map(
      (join) => "JOIN " + relation(join) + " ON " + column(join.on[0]) + " = " + column(join.on[1]),
    ),
  ].join("\n");
}
