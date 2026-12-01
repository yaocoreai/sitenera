import { orm } from "@platform/database/builder.ts";
import { isModelFieldSearchable, normalizeSearchText } from "./fixed-search.ts";
import { parseCmsColumnForm } from "../contract/field-key.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { CmsValidationError, uuid } from "../shared.ts";
import type { CmsFieldQueryOperator as FieldQueryOperator } from "../contract/field-query.ts";
import { cmsFieldType } from "../type-registry.ts";
import { encodeScaledInteger } from "./fixed-codec.ts";
import { cmsEntryQueryComparison, skipsCanonicalComparison } from "./query-comparison.ts";
import { pageEntryPredicate } from "./query-page.ts";
import { normalizedRemarkSql } from "./query-search.ts";
import { readQueryMemo } from "@platform/service/query-memo.ts";
import { fixedTablesExist } from "./fixed-tables.ts";
import { entryStorageFromRow, type EntityField, type EntityLayout } from "./entity-layout.ts";
import { entityTableExistsSql } from "./entity-presence.ts";
import { categoryListSql, type CategoryListScope } from "./category-list.ts";

function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }
function hasEntryPage(alias: "entry" | "child") {
  return `exists (select 1 from cms_pages page where page.id=${alias}.page_id)`;
}
function fieldColumn(field: EntityField) {
  return `entry.${identifier(field.column)}`;
}
function comparedColumn(columnSql: string, column: ReturnType<typeof cmsFieldType>["column"]) {
  return column.query === "extract" ? `json_extract(${columnSql}, '${column.extract}')` : columnSql;
}
function documentTextSql(columnSql: string) {
  const content = `json_extract(${columnSql}, '$.content')`;
  const rich = `(select group_concat(json_extract(node.value, '$.text'), ' ') from json_tree(${columnSql}) node where node.type='object' and json_type(node.value, '$.text')='text')`;
  return `case when json_valid(${columnSql}) and json_type(${columnSql}, '$.content')='text' then ${content} when json_valid(${columnSql}) then ${rich} else null end`;
}
function sortExpression(columnSql: string, provider: ReturnType<typeof cmsFieldType>) {
  return provider.translation === "document" ? documentTextSql(columnSql) : comparedColumn(columnSql, provider.column);
}
function orderedColumn(column: string, provider: ReturnType<typeof cmsFieldType>) {
  return provider.storage === "text" || provider.translation === "document" ? `${column} collate binary` : column;
}
function blankExpression(columnSql: string, provider: ReturnType<typeof cmsFieldType>) {
  return provider.storage === "text" || provider.translation === "document" || provider.column.query === "extract"
    ? `${columnSql} is null or trim(${columnSql})=''`
    : `${columnSql} is null`;
}
function referenceIdSql(field: EntityField, columnSql: string) {
  if (field.field.many) return `json_extract(${columnSql}, '$[0]')`;
  return field.field.storage === "refId" ? columnSql : `json_extract(${columnSql}, '$.id')`;
}
function titleField(layout: EntityLayout) {
  return layout.schema.fields.find((field) => field.definition.summary === "title")
    ?? layout.schema.fields.find((field) => field.definition.displayName === true);
}
async function referencedTitleOrder(database: Database, moduleKey: string, idSql: string, direction: string) {
  const db = orm(database);
  const row = await db
    .table("cms_modules")
    .selectRaw(`key,fixed_schema_json,${entityTableExistsSql()} as entity_active`)
    .whereRaw("key=?")
    .statement(moduleKey)
    .first<{ key: string; fixed_schema_json: string; entity_active: number }>();
  const storage = entryStorageFromRow(row);
  const title = storage && titleField(storage.layout);
  if (!storage || !title) return undefined;
  const provider = cmsFieldType(title.type);
  const column = sortExpression(`sort_target.${identifier(title.column)}`, provider);
  return {
    join: ` left join ${identifier(storage.layout.table)} sort_target on sort_target.id=${idSql}`,
    order: `case when ${blankExpression(column, provider)} then 1 else 0 end, ${orderedColumn(column, provider)} ${direction}, entry.id`,
  };
}
function scaledFilter(value: unknown, scale: number | undefined) {
  if (!scale) throw new CmsValidationError("Invalid filter");
  try { return encodeScaledInteger(value, scale); }
  catch { throw new CmsValidationError("Invalid filter"); }
}
function referenceId(value: unknown) {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") return value.id;
  throw new CmsValidationError("Invalid reference filter");
}

export async function queryEntityRows(database: Database, layout: EntityLayout, moduleId: string, input: Record<string, unknown>, options: Readonly<{
  openOnly?: boolean; defaultLocale: string; module: Readonly<{ type: string; route_prefix: string; entity_active?: number; key?: string; parent_key?: string | null; fixed_schema_json?: string }>;
}>) {
  const page = Math.max(1, Number.isSafeInteger(Number(input.page)) ? Number(input.page) : 1);
  const size = Number(input.pageSize ?? 20);
  const pageSize = Number.isSafeInteger(size) && size >= 1 ? Math.min(size, 100) : 20;
  const includeTotal = input.includeTotal !== false;
  const probeNext = !includeTotal && input.includeHasMore === true;
  const parentKey = options.module.parent_key;
  const fields = new Map(layout.fields.filter(({ field }) => !options.openOnly || field.definition.visibility !== "private").map((field) => [field.field.key, field]));
  const predicates = ["entry.module_id=?"];
  if (input.requirePage === true) predicates.push(hasEntryPage("entry"));
  const parameters: unknown[] = [moduleId];
  const tables = new Set([layout.table]);
  let prefix = "";
  const prefixParameters: unknown[] = [];
  const branches: string[] = [];
  if (input.categoryList && (input.parentBranchIds || input.categoryBranch)) {
    throw new CmsValidationError("A declared category list has its own membership");
  }
  const orderedCategory = input.categoryList
    ? categoryListSql(layout, options.module.fixed_schema_json ?? "{}", parentKey, input.categoryList as CategoryListScope, options.defaultLocale, options.openOnly)
    : undefined;
  if (orderedCategory) {
    tables.add(orderedCategory.table);
    tables.add("cms_index_references");
    branches.push(orderedCategory.cte);
    prefixParameters.push(orderedCategory.root);
    predicates.push(orderedCategory.predicate);
    parameters.push(...orderedCategory.membershipArgs);
  }
  const addCategoryBranch = (name: string, table: string, rootIds: readonly string[]) => {
    tables.add(table);
    const marks = rootIds.map(() => "?").join(",");
    branches.push(`${name}(id) as (select id from ${identifier(table)} where id in (${marks}) and status='active' union select child.id from ${identifier(table)} child join ${name} branch on child.parent_entry_id=branch.id where child.status='active')`);
    for (const rootId of rootIds) prefixParameters.push(uuid(rootId, "rootEntryId"));
  };
  const categoryMembership = (name: string, many: boolean, columnSql: string, includeParent: boolean) => {
    const listed = many
      ? `entry.id in (select hits.owner_id from (select distinct ref.owner_id from cms_index_references ref where ref.resource_type='module' and ref.resource_id in (select id from ${name}) and ref.owner_type='siteModuleEntry' and ref.field_key=? and ref.locale=?) hits)`
      : `${columnSql} in (select id from ${name})`;
    return includeParent ? `(entry.parent_entry_id in (select id from ${name}) or ${listed})` : listed;
  };
  if (input.parentBranchIds !== undefined) {
    const roots = input.parentBranchIds;
    if (!Array.isArray(roots) || !roots.length || roots.length > 64) throw new CmsValidationError("Invalid parent category branch");
    if (!parentKey) throw new CmsValidationError("Parent category branch requires a parent module");
    addCategoryBranch("primary_branch", `cms_entry_${parentKey}`, roots);
    predicates.push("entry.parent_entry_id in (select id from primary_branch)");
  }
  if (input.categoryBranch !== undefined) {
    if (!input.categoryBranch || typeof input.categoryBranch !== "object" || Array.isArray(input.categoryBranch)) throw new CmsValidationError("Invalid category branch");
    const branch = input.categoryBranch as { rootEntryId?: unknown; rootEntryIds?: unknown; referenceFieldKey?: unknown };
    const rootIds = [...new Set([
      ...(typeof branch.rootEntryId === "string" ? [branch.rootEntryId] : []),
      ...(Array.isArray(branch.rootEntryIds) ? branch.rootEntryIds.filter((id): id is string => typeof id === "string") : []),
    ])];
    if (!rootIds.length || rootIds.length > 64 || typeof branch.referenceFieldKey !== "string") throw new CmsValidationError("Invalid category branch");
    const field = fields.get(branch.referenceFieldKey);
    if (!field?.field.reference || cmsFieldType(field.field.type).resource !== "module") throw new CmsValidationError("Category branch requires a filterable module reference field");
    addCategoryBranch("category_branch", `cms_entry_${field.field.reference}`, rootIds);
    const column = fieldColumn(field);
    if (field.field.many) {
      tables.add("cms_index_references");
      parameters.push(field.field.key, options.defaultLocale.toLowerCase());
    }
    predicates.push(categoryMembership("category_branch", field.field.many, column, parentKey === field.field.reference));
  }
  if (input.requireActive === true || (orderedCategory && options.openOnly)) predicates.push("entry.status='active'");
  let matchChildStatus = input.requireActive === true;
  const filters = Array.isArray(input.filters) ? input.filters : [];
  if (filters.length > 10) throw new CmsValidationError("CMS entry query allows at most 10 filters");
  const db = orm(database);
  for (const value of filters) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("Invalid filter");
    const filter = value as { field?: unknown; operator?: unknown; value?: unknown };
    const key = String(filter.field ?? ""), operator = String(filter.operator ?? "");
    if (key === "status" && operator === "eq") matchChildStatus = true;
    if (key === "pagePath" || key === "includeInSitemap") {
      predicates.push(pageEntryPredicate(key, operator, filter.value, parameters, options.module));
      continue;
    }
    const builtin: Record<string, string> = { id: "id", status: "status", parentEntryId: "parent_entry_id", sortOrder: "sort_order", createdAt: "created_at" };
    if (Object.hasOwn(builtin, key)) {
      predicates.push(cmsEntryQueryComparison(`entry.${builtin[key]}`, operator, filter.value, parameters, undefined, key === "sortOrder"));
      continue;
    }
    const item = fields.get(key);
    const field = item?.field;
    if (!item || !field || !cmsFieldType(field.type).operators.some((op) => op !== "exists")) throw new CmsValidationError(`Query filter is not allowed: ${key}.${operator}`);
    const provider = cmsFieldType(field.type);
    if (operator !== "exists" && !provider.operators.includes(operator as FieldQueryOperator)) throw new CmsValidationError(`Query filter is not allowed: ${key}.${operator}`);
    const column = fieldColumn(item);
    if (operator === "exists") {
      const present = field.many ? `${column} is not null and ${column}<>'[]'` : `${column} is not null`;
      predicates.push(filter.value === false ? `not (${present})` : `(${present})`);
      continue;
    }
    if (provider.column.query === "index") {
      if (operator !== "contains") throw new CmsValidationError(`Query filter is not allowed: ${key}.${operator}`);
      if (!provider.reference) throw new CmsValidationError(`Reference provider is missing: ${field.type}`);
      const targetId = referenceId(filter.value);
      tables.add("cms_index_references");
      if (provider.reference.resourceType === "module" && field.reference && field.reference === parentKey) {
        const name = `category_member_${branches.length}`;
        addCategoryBranch(name, `cms_entry_${field.reference}`, [targetId]);
        parameters.push(field.key, options.defaultLocale.toLowerCase());
        predicates.push(categoryMembership(name, true, "", true));
        continue;
      }
      parameters.push(provider.reference.resourceType, targetId, field.key, options.defaultLocale.toLowerCase());
      predicates.push("entry.id in (select ref.owner_id from cms_index_references ref where ref.resource_type=? and ref.resource_id=? and ref.owner_type='siteModuleEntry' and ref.field_key=? and ref.locale=?)");
      continue;
    }
    const convert = (item: unknown) => field.storage === "refId" ? referenceId(item) : field.storage === "boolean" && typeof item === "boolean" ? Number(item) : field.storage === "integer" ? scaledFilter(item, provider.column.scale) : field.storage === "json" && provider.column.query !== "extract" && !skipsCanonicalComparison(operator) ? JSON.stringify(item) : item;
    const converted = Array.isArray(filter.value) && ["in", "notIn", "between"].includes(operator) ? filter.value.map(convert) : convert(filter.value);
    const queryColumn = comparedColumn(column, provider.column);
    predicates.push(`${column} is not null and ${cmsEntryQueryComparison(queryColumn, operator, converted, parameters, field.storage === "text" || provider.column.query === "extract" ? field.type : undefined, field.storage === "integer" || field.storage === "boolean")}`);
  }
  if (branches.length) prefix = `recursive ${branches.join(",")} `;
  const keyword = typeof input.keyword === "string" ? normalizeSearchText(input.keyword) : "";
  if (keyword) {
    const asciiKeyword = /^[\x00-\x7f]+$/.test(keyword);
    const matches = asciiKeyword ? ["entry.id=?", "instr(lower(entry.id),?)>0"] : ["0=1"];
    if (asciiKeyword) parameters.push(keyword, keyword);
    const searchKeys = [...fields.values()].filter(({ field }) => isModelFieldSearchable(field)).map(({ field }) => field.key);
    if (searchKeys.length) {
      const locale = typeof input.locale === "string" && input.locale.trim() ? input.locale.trim().toLowerCase() : options.defaultLocale.toLowerCase();
      const memo = readQueryMemo();
      if (memo) {
        const ids = await keywordOwnerIds(database, memo.keywordOwners, locale, searchKeys, keyword);
        if (!ids) return { rows: [], total: 0, page, pageSize, hasMore: false };
        const indexed = "entry.id in (select value from json_each(?))";
        matches.push(locale === options.defaultLocale.toLowerCase() ? indexed : `(entry.translation_generation=entry.translation_applied and ${indexed})`);
        parameters.push(JSON.stringify(ids));
      } else {
        tables.add("cms_index_search");
        const indexed = "entry.id in (select hits.owner_id from (select distinct search.owner_id from cms_index_search search where search.locale=? and search.field_key in (select value from json_each(?)) and instr(search.search_text,?)>0) hits)";
        matches.push(locale === options.defaultLocale.toLowerCase() ? indexed : `(entry.translation_generation=entry.translation_applied and ${indexed})`);
        parameters.push(locale, JSON.stringify(searchKeys), keyword);
      }
    }
    if (!options.openOnly) {
      matches.push(`instr(${normalizedRemarkSql("entry.remark")},?)>0`);
      parameters.push(keyword);
    }
    predicates.push(`(${matches.join(" or ")})`);
  }
  const sort = input.sort && typeof input.sort === "object" && !Array.isArray(input.sort) ? input.sort as { field?: unknown; direction?: unknown; createdAtDirection?: unknown; sortOrderDirection?: unknown } : {};
  const key = typeof sort.field === "string" ? sort.field : "createdAt";
  const direction = sort.direction === "desc" ? "desc" : "asc";
  const builtin: Record<string, string> = { status: "status", parentEntryId: "parent_entry_id", sortOrder: "sort_order", createdAt: "created_at" };
  let order = "";
  let sortJoin = "";
  if ((key === "remark" || key === "pageRemark") && !options.openOnly) {
    order = `case when entry.remark is null or trim(entry.remark)='' then 1 else 0 end, entry.remark collate binary ${direction}, entry.id`;
  } else if (key === "parentEntryId") {
    const referenced = parentKey && await referencedTitleOrder(database, parentKey, "entry.parent_entry_id", direction);
    if (referenced) {
      sortJoin = referenced.join;
      order = referenced.order;
    }
  }
  if (!order && Object.hasOwn(builtin, key)) {
    const column = `entry.${builtin[key]}`;
    const createdAtDirection = sort.createdAtDirection === "asc" || sort.createdAtDirection === "desc" ? sort.createdAtDirection : undefined;
    const sortOrderDirection = sort.sortOrderDirection === "asc" || sort.sortOrderDirection === "desc" ? sort.sortOrderDirection : undefined;
    order = key === "sortOrder" && createdAtDirection
      ? `${column} ${direction}, entry.created_at ${createdAtDirection}, entry.id ${createdAtDirection}`
      : key === "createdAt" && sortOrderDirection
        ? `${column} ${direction}, entry.sort_order ${sortOrderDirection}, entry.id`
        : `${column} ${direction}, entry.id`;
  } else if (!order) {
    const item = fields.get(key), provider = item && cmsFieldType(item.field.type);
    if (!item || !provider) throw new CmsValidationError(`Query sort is not allowed: ${key}`);
    const stored = fieldColumn(item);
    const referenced = provider.resource === "module" && item.field.reference
      ? await referencedTitleOrder(database, item.field.reference, referenceIdSql(item, stored), direction)
      : undefined;
    if (referenced) {
      sortJoin = referenced.join;
      order = referenced.order;
    } else {
      const column = sortExpression(stored, provider);
      order = `case when ${blankExpression(column, provider)} then 1 else 0 end, ${orderedColumn(column, provider)} ${direction}, entry.id`;
    }
  }
  if (key !== "createdAt" && key !== "sortOrder" && (sort.createdAtDirection === "asc" || sort.createdAtDirection === "desc")) {
    order = order.replace(/, entry\.id$/, `, entry.created_at ${sort.createdAtDirection}, entry.id`);
  }
  if (orderedCategory && !input.sort) {
    const direction = orderedCategory.createdAtDirection;
    sortJoin = orderedCategory.orderJoin;
    order = `${orderedCategory.sortOrder} desc, entry.created_at ${direction}, entry.id ${direction}`;
  }
  const joinArgs = orderedCategory && !input.sort ? orderedCategory.orderArgs : [];
  if (prefixParameters.length + parameters.length + joinArgs.length + 2 > 100) throw new CmsValidationError("Reduce the number of filter values in this query");
  if (options.module.entity_active && options.module.key === layout.moduleKey) tables.delete(layout.table);
  if (tables.size && !await fixedTablesExist(database, [...tables])) return { rows: [], total: 0, page, pageSize, hasMore: false };
  const where = predicates.join(" and "), table = identifier(layout.table);
  const requested = Array.isArray(input.fieldKeys) ? new Set(input.fieldKeys.filter((key): key is string => typeof key === "string")) : undefined;
  const selected = [...fields.values()].filter(item => !requested || requested.has(item.field.key));
  const readKeys = new Set(selected.map(item => item.field.key));
  for (const { field } of selected) {
    if (!field.locale || field.type !== "table") continue;
    const dependency = parseCmsColumnForm(field.definition.columnForm as string | undefined);
    if (dependency) readKeys.add(dependency.field);
  }
  const projected = layout.fields.filter(item => readKeys.has(item.field.key));
  const base = ["id", "module_id", "parent_entry_id", "page_id", "remark", "create_fingerprint", "sort_order", "status", "revision", "created_at", "updated_at", "translation_generation", "translation_applied", "translation_attempted_at"];
  const columns = projected.length < layout.fields.length ? [...base.map((column) => `entry.${column}`), ...projected.map(item => `entry.${identifier(item.column)}`)].join(",") : "entry.*";
  const entryTable = db.table(layout.table).as("entry");
  const childFlag = input.includeHasChildren === true && !options.openOnly
    ? `, exists(select 1 from ${table} child where child.parent_entry_id=entry.id and child.module_id=entry.module_id${matchChildStatus ? " and child.status=entry.status" : ""}${input.requirePage === true ? ` and ${hasEntryPage("child")}` : ""}) as has_children`
    : "";
  const listed = entryTable.selectRaw(columns + childFlag).withRaw(prefix, ...prefixParameters).joinRaw(sortJoin, ...joinArgs)
    .whereRaw(where, ...parameters).orderByRaw(order).limitRaw("?", pageSize + Number(probeNext)).offsetRaw("?", (page - 1) * pageSize).statement();
  if (!includeTotal) {
    const rows = await listed.all<Record<string, unknown>>();
    const hasMore = rows.results.length > pageSize;
    return { rows: hasMore ? rows.results.slice(0, pageSize) : rows.results, total: 0, page, pageSize, hasMore };
  }
  const [rows, count] = await database.batch([
    listed,
    entryTable.selectRaw("count(*) as count").withRaw(prefix,...prefixParameters).whereRaw(where,...parameters).statement(),
  ]);
  const total = Number((count?.results?.[0] as { count?: number } | undefined)?.count ?? 0);
  return { rows: (rows?.results ?? []) as Record<string, unknown>[], total, page, pageSize, hasMore: page * pageSize < total };
}

function shareIds<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>) {
  const cached = map.get(key);
  if (cached) return cached;
  const pending = load().catch((error: unknown) => {
    map.delete(key);
    throw error;
  });
  map.set(key, pending);
  return pending;
}

function keywordOwnerIds(database: Database, cache: Map<string, Promise<readonly string[] | undefined>>, locale: string, fieldKeys: readonly string[], keyword: string) {
  return shareIds(cache, `${locale}\n${keyword}\n${JSON.stringify(fieldKeys)}`, async () => {
    if (!await fixedTablesExist(database, ["cms_index_search"])) return undefined;
    const db = orm(database);
    const rows = await db
      .table("cms_index_search")
      .as("search")
      .selectRaw("distinct search.owner_id as id")
      .whereRaw(
        "search.locale=? and search.field_key in (select value from json_each(?)) and instr(search.search_text,?)>0",
        locale,
        JSON.stringify(fieldKeys),
        keyword,
      )
      .getResult<{ id: string }>();
    return rows.results.map((row) => row.id);
  });
}
