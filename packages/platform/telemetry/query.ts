import type { TelemetryDataset } from "./definition.ts";

export type TelemetryAggregate = "count" | "countDistinct" | "sum";

export type TelemetrySelect = Readonly<{
  aggregate: TelemetryAggregate;
  field?: string;
  alias: string;
  where?: TelemetryFilter;
}>;

export type TelemetryFilter = Readonly<{
  field: string;
  op: "eq" | "ne" | "gte" | "lt";
  value: string | number;
}>;

export type TelemetryQuery = Readonly<{
  select: readonly TelemetrySelect[];
  where?: readonly TelemetryFilter[];
  excludeTimeRanges?: readonly { start: string; end: string }[];
  groupBy?: readonly string[];
  groupByDay?: Readonly<{ alias: string; timeZone: string }>;
  groupByHour?: Readonly<{ alias: string; timeZone: string }>;
  orderBy?: Readonly<{ alias: string; direction: "asc" | "desc" }>;
  limit?: number;
}>;

export type TelemetryDialect = "duckdb" | "cloudflare";

const aliasPattern = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

export function compileTelemetryQuery(
  dataset: TelemetryDataset,
  table: string,
  query: TelemetryQuery,
  dialect: TelemetryDialect,
  weighted = dialect === "cloudflare",
) {
  if (!query.select.length) throw new Error("Telemetry query needs a select");
  const columns = fieldColumns(dataset);
  const timeColumn = dialect === "cloudflare" ? "timestamp" : "ts";
  const groups = query.groupBy ?? [];
  const calendar = [
    { group: query.groupByDay, format: "%Y-%m-%d" },
    { group: query.groupByHour, format: "%H" },
  ].flatMap(({ group, format }) => {
    if (!group) return [];
    new Intl.DateTimeFormat("en", { timeZone: group.timeZone });
    const zone = sqlString(group.timeZone);
    const expression = dialect === "cloudflare"
      ? `formatDateTime(timestamp, '${format}', ${zone})`
      : `strftime(timezone(${zone}, ts AT TIME ZONE 'UTC'), '${format}')`;
    return [{ alias: assertAlias(group.alias), expression }];
  });
  const groupColumns = [...groups.map((field) => column(columns, field)), ...calendar.map(({ alias }) => alias)];
  const select = [
    ...calendar.map(({ alias, expression }) => `${expression} AS ${alias}`),
    ...groups.map((field) => `${column(columns, field)} AS ${assertAlias(field)}`),
    ...query.select.map((item) => `${aggregateSql(item, columns, dialect, weighted)} AS ${assertAlias(item.alias)}`),
  ];
  if (weighted) select.push("max(_sample_interval) AS __sample_interval");
  const where = (query.where ?? []).map((filter) => predicateSql(filter, columns, timeColumn, dialect));
  for (const { start, end } of query.excludeTimeRanges ?? []) {
    const lower = predicateSql({ field: "timestamp", op: "gte", value: start }, columns, timeColumn, dialect);
    const upper = predicateSql({ field: "timestamp", op: "lt", value: end }, columns, timeColumn, dialect);
    where.push(`NOT (${lower} AND ${upper})`);
  }
  const order = query.orderBy
    ? `${assertAlias(query.orderBy.alias)} ${query.orderBy.direction === "asc" ? "ASC" : "DESC"}`
    : "";
  const limit = query.limit === undefined ? "" : ` LIMIT ${assertLimit(query.limit)}`;
  return [
    `SELECT ${select.join(", ")}`,
    `FROM ${dialect === "cloudflare" ? table : quoteIdentifier(table)}`,
    where.length ? `WHERE ${where.join(" AND ")}` : "",
    groupColumns.length ? `GROUP BY ${groupColumns.join(", ")}` : "",
    order ? `ORDER BY ${order}` : "",
    limit,
  ].filter(Boolean).join(" ");
}

export function readTelemetryRows(
  rows: readonly Record<string, unknown>[],
  select: readonly TelemetrySelect[],
  scale: boolean,
) {
  let sampled = false;
  const aliases = new Map(select.map((item) => [item.alias, item.aggregate]));
  const result = rows.map((row) => {
    if (scale && numberValue(row.__sample_interval) > 1) sampled = true;
    const next: Record<string, string | number | null> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === "__sample_interval") continue;
      const aggregate = aliases.get(key);
      if (aggregate) next[key] = numberValue(value);
      else next[key] = typeof value === "number" ? value : value == null ? null : String(value);
    }
    return next;
  });
  return { rows: result, sampled };
}

export function fieldColumns(dataset: TelemetryDataset) {
  const columns = new Map<string, string>();
  if (dataset.index) columns.set(dataset.index, "index1");
  dataset.strings.forEach((name, index) => columns.set(name, `blob${index + 1}`));
  dataset.numbers.forEach((name, index) => columns.set(name, `double${index + 1}`));
  return columns;
}

function aggregateSql(item: TelemetrySelect, columns: ReadonlyMap<string, string>, dialect: TelemetryDialect, weighted: boolean) {
  if (item.aggregate === "count" && !item.field) return weighted ? "sum(_sample_interval)" : "count(*)";
  const target = column(columns, item.field ?? "");
  if (item.aggregate === "countDistinct") {
    if (!item.where) return `count(distinct ${target})`;
    const condition = predicateSql(item.where, columns, dialect === "cloudflare" ? "timestamp" : "ts", dialect);
    if (dialect === "duckdb") return `count(distinct if(${condition}, ${target}, NULL))`;
    const fallback = target.startsWith("double") ? "0" : "''";
    const excluded = `max(if(${condition}, 0, 1))`;
    const includedFallback = `max(if((${condition}) AND ${target} = ${fallback}, 1, 0))`;
    return `count(distinct if(${condition}, ${target}, ${fallback})) - ${excluded} * (1 - ${includedFallback})`;
  }
  if (item.aggregate === "sum") return weighted ? `sum(_sample_interval * ${target})` : `sum(${target})`;
  if (dialect === "cloudflare") return `sumIf(_sample_interval, ${target} = ${target})`;
  if (weighted) return `sum(_sample_interval) FILTER (WHERE ${target} IS NOT NULL)`;
  return `count(${target})`;
}

function predicateSql(
  filter: TelemetryFilter,
  columns: ReadonlyMap<string, string>,
  timeColumn: string,
  dialect: TelemetryDialect,
) {
  const operator = filter.op === "eq" ? "=" : filter.op === "ne" ? "!=" : filter.op === "gte" ? ">=" : "<";
  if (filter.field === "timestamp") {
    if (dialect === "cloudflare") {
      const text = String(filter.value);
      const utc = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)
        ? `${text.replace(" ", "T")}Z` : text;
      const milliseconds = Date.parse(utc);
      if (!Number.isFinite(milliseconds)) throw new Error("Invalid telemetry timestamp");
      const boundary = Math.ceil(milliseconds / 1000) * 1000;
      if (boundary !== milliseconds && (filter.op === "eq" || filter.op === "ne")) return filter.op === "eq" ? "0 = 1" : "1 = 1";
      const literal = sqlString(new Date(boundary).toISOString().slice(0, 19).replace("T", " "));
      return `${timeColumn} ${operator} toDateTime(${literal}, 'UTC')`;
    }
    return `${timeColumn} ${operator} TIMESTAMP ${sqlString(String(filter.value))}`;
  }
  const value = typeof filter.value === "number" ? sqlNumber(filter.value) : sqlString(filter.value);
  return `${column(columns, filter.field)} ${operator} ${value}`;
}

function column(columns: ReadonlyMap<string, string>, field: string) {
  const found = columns.get(field);
  if (!found) throw new Error(`Unknown telemetry field: ${field}`);
  return found;
}

function assertAlias(alias: string) {
  if (!aliasPattern.test(alias)) throw new Error(`Invalid telemetry alias: ${alias}`);
  return alias;
}

function assertLimit(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("Invalid telemetry limit");
  return String(limit);
}

function quoteIdentifier(value: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(`Invalid telemetry table: ${value}`);
  return `"${value}"`;
}

function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlNumber(value: number) {
  if (!Number.isFinite(value)) throw new Error("Invalid telemetry number");
  return String(value);
}

function numberValue(value: unknown) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}
