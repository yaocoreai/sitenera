import type { SqlDialect } from "@platform/database/query.ts";

const presentation = ["label", "options", "items", "fields", "summary", "required", "locale"] as const;

export function keywordModuleSchema(dialect: SqlDialect = "sqlite") {
  if (dialect === "sqlite") return "fixed_schema_json";
  if (dialect === "postgres") {
    const omitted = presentation.map(key => "'" + key + "'").join(",");
    return `case when jsonb_typeof(fixed_schema_json::jsonb->'entryProperties')='array' then
      jsonb_set(fixed_schema_json::jsonb,'{entryProperties}',coalesce((
        select jsonb_agg(case when jsonb_typeof(field)='object' then field-array[${omitted}] else field end order by seq)
        from jsonb_array_elements(fixed_schema_json::jsonb->'entryProperties') with ordinality props(field,seq)
      ),'[]'::jsonb))::text else fixed_schema_json end as fixed_schema_json`;
  }
  const omitted = presentation.map(key => "'$." + key + "'").join(",");
  return `case when lower(json_type(fixed_schema_json->'$.entryProperties'))='array' then
    cast(json_set(fixed_schema_json,'$.entryProperties',coalesce((
      select json_arrayagg(json_remove(props.field,${omitted}))
      from json_table(fixed_schema_json,'$.entryProperties[*]' columns(field json path '$')) props
    ),json_array())) as char character set utf8mb4) else fixed_schema_json end as fixed_schema_json`;
}
