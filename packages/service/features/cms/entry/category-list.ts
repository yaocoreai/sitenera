import { CmsValidationError, uuid } from "../shared.ts";
import { moduleKeyPattern, propertyKeyPattern } from "../contract/manifest-rules.ts";
import type { EntityLayout } from "./entity-layout.ts";

export type CategoryListDefinition = Readonly<{
  key: string;
  field: string;
  includePrimaryParent?: boolean;
  includeDescendants?: boolean;
}>;

export type CategoryListScope = Readonly<{ listKey: string; categoryEntryId: string }>;

export function validateCategoryLists(
  lists: readonly CategoryListDefinition[],
  fields: readonly { key: string; type: string; reference?: string; locale?: boolean }[],
  parentKey?: string | null,
) {
  const keys = new Set<string>();
  const fieldKeys = new Set<string>();
  for (const list of lists) {
    const field = fields.find((item) => item.key === list.field);
    if (!propertyKeyPattern.test(list.key) || list.key.length > 64 || keys.has(list.key) || fieldKeys.has(list.field)
      || field?.type !== "modules" || !field.reference || field.locale
      || (list.includePrimaryParent && field.reference !== parentKey)) {
      throw new CmsValidationError(`Invalid category list: ${list.key}`);
    }
    keys.add(list.key);
    fieldKeys.add(list.field);
  }
}

export function categoryListsFromSchema(fixedSchemaJson: string): readonly CategoryListDefinition[] {
  return (JSON.parse(fixedSchemaJson) as { categoryLists?: CategoryListDefinition[] }).categoryLists ?? [];
}

export function categoryListSql(
  layout: EntityLayout, fixedSchemaJson: string, parentKey: string | null | undefined,
  scope: CategoryListScope, locale: string, openOnly?: boolean,
) {
  const root = uuid(scope.categoryEntryId, "categoryEntryId");
  const list = categoryListsFromSchema(fixedSchemaJson).find((item) => item.key === scope.listKey);
  const field = layout.fields.find((item) => item.field.key === list?.field)?.field;
  if (!list || field?.type !== "modules" || !field.reference || !moduleKeyPattern.test(field.reference)
    || (list.includePrimaryParent && field.reference !== parentKey) || (openOnly && field.definition.visibility === "private")) {
    throw new CmsValidationError("Unknown or unavailable CMS category list");
  }
  const table = `cms_entry_${field.reference}`;
  const members = "category_list_members";
  const cte = `${members}(id) as (
    select root.id from "${table}" root
    join cms_modules taxonomy on taxonomy.id=root.module_id
    where root.id=? and root.status='active' and taxonomy.status='active'${openOnly ? " and taxonomy.visibility='public'" : ""}
    ${list.includeDescendants ? `union select child.id from ${members} branch cross join "${table}" child where child.parent_entry_id=branch.id and child.status='active'` : ""}
  )`;
  const primary = list.includePrimaryParent
    ? `select linked.id from "${layout.table}" linked where linked.parent_entry_id in (select id from ${members}) union all`
    : "";
  const predicate = `entry.id in (
    ${primary}
    select ref.owner_id from cms_index_references ref where ref.resource_type='module'
      and ref.resource_id in (select id from ${members}) and ref.owner_type='siteModuleEntry'
      and ref.field_key=? and ref.locale=?
  )`;
  return {
    table, taxonomyKey: field.reference, cte, root,
    predicate,
    membershipArgs: [field.key, locale.toLowerCase()] as const,
    orderJoin: "left join cms_category_list_orders scoped on scoped.module_id=entry.module_id and scoped.list_key=? and scoped.category_entry_id=? and scoped.entry_id=entry.id",
    orderArgs: [list.key, root] as const,
    sortOrder: "coalesce(scoped.sort_order, entry.sort_order)",
    createdAtDirection: JSON.parse(fixedSchemaJson).listCreatedAt === "desc" ? "desc" as const : "asc" as const,
  };
}
