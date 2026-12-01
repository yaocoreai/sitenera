import { richDocumentText } from "../field/rich-document-text.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import { ownFieldValue } from "../value/field-value.ts";
import { isModelFieldSearchable } from "./fixed-search.ts";
import type { ModelField, ModelFields } from "./model-fields.ts";
import { decodeEntityValue } from "./entity-codec.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { TranslationValidationError, normalizeTranslationLocale } from "../../../common/translation/service.ts";
import { assertEnabledLocaleSegment, assertPublicRouteSegment, joinRoutePath } from "../public-path.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, status, text, uuid } from "../shared.ts";
import { cmsSiteConfigKey, cmsSiteOwnerId } from "../site/document.ts";
import { assertOpenModuleVisibility } from "../module/service.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { cmsModuleKindEntryPage, type CmsModuleKind } from "@service/features/cms/contract/module-kind.ts";
import { isCmsLinkValue, type CmsLinkValue } from "../contract/link.ts";
import { cmsRecordStatuses, type CmsRecordStatus } from "../contract/record-status.ts";
import { type CmsSummaryRole } from "@service/features/cms/contract/summary-role.ts";
import { cmsEmbedFact, cmsValueBehavior } from "../value/behavior.ts";
import { cmsFieldType } from "../type-registry.ts";
import { formatAssetReference, formatModuleReference, parseCmsReference, readCmsSelectOption } from "../value/index.ts";
import { ownerTranslationKey } from "../field/owner-translation.ts";
import { pageDetailBase } from "../theme/details.ts";
import { copyPageContentLocales } from "../theme/service.ts";
import { createCmsSeoService } from "../seo/service.ts";
import { copyTranslationDocument } from "../translation-submit.ts";
import { prepareCmsTranslationSource } from "../translation-sources.ts";
import { errorTemplateKey } from "@service/features/cms/contract/error-template.ts";
import { collectKnownFieldRefs } from "../page/ref-scan.ts";
import { readFixedTranslations } from "./fixed-translation-read.ts";
import { entryDefinitionsMatchSql, parseEntityLayout, readEntryStorage, type EntityLayout } from "./entity-layout.ts";
import { decodeEntityFields, readEntityFields } from "./entity-values.ts";
import { fixedTranslationSource } from "./fixed-translation.ts";
import { markEntryLists, listParent, readQueryModule } from "./list-cache.ts";
import { hydrateListSlice, readListPage } from "./list-page.ts";
import { queryEntityRows } from "./entity-query.ts";
import { readEntryRows } from "./entity-lookup.ts";
import { deleteEntityEntry } from "./entity-delete.ts";
import { applyEntryReorder, type EntryReorderInput } from "./reorder.ts";
import { listStorageEntriesByIds } from "../../../common/storage/service.ts";
import { assetProviderUsesStorageCatalog, editorDeliveryUrl } from "../asset/providers.ts";
import { categoryListsFromSchema } from "./category-list.ts";

export type CmsEntryDependencies = Readonly<{
  translation?: Translation;
  cache?: Cache;
  publicStorageBase?: string;
}>;

type CmsEntryEditorResolveItem = Readonly<{
  reference: `module.${string}`;
  id: string;
  title?: string;
  image?: Readonly<{ assetId: string; url?: string }>;
  href?: string;
  remark?: string;
  link?: CmsLinkValue;
}>;

export function createCmsEntryService(database: Database, dependencies: CmsEntryDependencies = {}) {
  return {
    async list(moduleIdInput: string, input: Readonly<{ offset: number; limit: number; status?: string; parentEntryId?: string }>): Promise<{ items: Awaited<ReturnType<typeof presentEntityList>>; total: number }> {
      const moduleId = uuid(moduleIdInput, "moduleId");
      const module = await readQueryModule(database, moduleId);
      if (!module) throw new CmsNotFoundError("CMS module not found");
      const layout = module.entity_active ? parseEntityLayout(module.fixed_schema_json, module.key) : undefined;
      const title = layout ? displayField(layout.schema) : undefined;
      if (!layout) return { items: await presentEntityList(database, [], undefined), total: Number(0) };
      const table = fixedIdentifier(layout.table);
      const predicates = ["module_id=?"];
      const values: unknown[] = [moduleId];
      if (input.status) {
        predicates.push("status=?");
        values.push(status(input.status));
      }
      if (input.parentEntryId) {
        predicates.push("parent_entry_id=?");
        values.push(uuid(input.parentEntryId, "parentEntryId"));
      }
      const where = predicates.join(" and ");
      const columns = "id,module_id,parent_entry_id,page_id,remark,sort_order,status,revision,created_at,updated_at";
      const display = title ? ", " + fixedIdentifier(title.column) + " as display_value" : "";
      const db = orm(database);
      const [listed, counted] = await database.batch([
        db
          .table(fromExpression(table))
          .selectRaw(`${columns}${display}`)
          .whereRaw(where)
          .orderByRaw("sort_order, id")
          .limitRaw("?")
          .offsetRaw("?")
          .statement(...values, input.limit, input.offset),
        db
          .table(fromExpression(table))
          .selectRaw("count(*) as count")
          .whereRaw(where)
          .statement(...values),
      ]);
      const rows = (listed?.results ?? []) as readonly (EntryRow & {display_value?: unknown})[];
      const count = counted?.results?.[0] as { count: number } | undefined;
      if (!count) throw new Error("CMS entry count query returned no row");
      const total = Number(count.count);
      const items = await presentEntityList(database, rows, title);
      return { items, total };
    },
    async get(idInput: string) {
      const id = uuid(idInput, "entryId");
      const row = (await readEntryRows(database, [id])).get(id) as EntryRow | undefined;
      return row ? toEntry(database, row) : undefined;
    },
    async create(moduleIdInput: string, input: Record<string, unknown>) {
      const module = await requireModule(database, moduleIdInput);
      const storage = await readEntryStorage(database, module.id);
      const entity = storage?.layout;
      if (!entity) throw new CmsConflictError("CMS entity table is missing");
      const entryTable = fixedIdentifier(entity.table);
      const id = input.requestId === undefined ? crypto.randomUUID() : uuid(input.requestId, "requestId");
      const now = new Date().toISOString();
      const entryStatus = status(input.status);
      const placeFirst = input.placement === "first";
      if (placeFirst && input.sortOrder !== undefined) throw new CmsValidationError("Entry placement cannot be combined with an explicit sort order");
      const sortOrder = input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder", 0);
      const parentId = input.parentEntryId == null || input.parentEntryId === "" ? null : uuid(input.parentEntryId, "parentEntryId");
      const entryPage = cmsModuleKindEntryPage(module.type);
      if (entryPage === "forbidden" && input.page != null) throw new CmsValidationError("Model entries cannot declare a page");
      if (entryPage !== "forbidden" && input.page == null) throw new CmsValidationError("Page is required");
      const page = entryPage === "forbidden" ? null : pageInput(input.page, id);
      const remark = input.remark === undefined ? page?.remark : readPageRemark(input.remark);
      const order = placeFirst ? { placement: "first" } : { sortOrder };
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ moduleId: module.id, parentId, ...order, status: entryStatus, page, ...(input.remark !== undefined ? { remark } : {}) })));
      const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const replay = async () => {
        if (input.requestId === undefined) return undefined;
        const found = (await readEntryRows(database, [id])).get(id) as { create_fingerprint: string | null } | undefined;
        if (!found) return undefined;
        if (found.create_fingerprint !== fingerprint) throw new CmsConflictError("CMS entry request id already used");
        return required(await this.get(id));
      };
      const existing = await replay();
      if (existing) return existing;
      const siteSnapshot = await requireOperationalSite(database, cmsSiteOwnerId);
      await parentEntry(database, module.id, parentId, null);
      const pageId = page ? crypto.randomUUID() : null;
      const statements: DatabaseStatement[] = [];
      const db = orm(database);
      statements.push(db
        .table("cms_modules")
        .where("id", module.id)
        .update({ entry_epoch: increment("entry_epoch", 1) })
        .statement());
      statements.push(db.table().selectRaw("1 * (case when exists (select 1 from config_records where key=? and version=? and deleted_at is null) then 1 else json_extract('CMS site changed', '$') end) as valid", cmsSiteConfigKey, siteSnapshot.version).statement());
      statements.push(entryLayoutGuard(database, module.id, entity));
      if (parentId) statements.push(await parentExistenceGuard(database, parentId, module.id));
      if (page && pageId) {
        const path = joinRoutePath(module.route_prefix, page.routeKey);
        assertPublicRouteSegment(path);
        const locales = await readCmsSiteLocales(database, undefined, dependencies.cache);
        if (locales) assertEnabledLocaleSegment(path, locales.supportedLocales);
        const db = orm(database);
        statements.push(db
          .table("cms_pages")
          .insert({
            id: pageId,
            module_id: module.id,
            route_prefix: module.route_prefix,
            route_key: page.routeKey,
            route_path: path,
            template_key: page.templateKey,
            content_json: "{}",
            status: entryStatus,
            remark: remark ?? null,
            created_at: now,
            updated_at: now,
          })
          .statement());
      }
      const includeCategoryRanks = placeFirst && categoryListsFromSchema(module.fixed_schema_json).length > 0;
      const orderCandidates = placeFirst ? cmsRecordStatuses.map(() =>
        `select (select sort_order from ${entryTable} where status=? and module_id=? order by sort_order desc limit 1) as sort_order`,
      ) : [];
      if (includeCategoryRanks) orderCandidates.push("select (select sort_order from cms_category_list_orders where module_id=? order by sort_order desc limit 1)");
      const orderExpression = placeFirst ? "coalesce(max(sort_order), -1) + 1" : "?";
      const source = placeFirst ? ` from (${orderCandidates.join(" union all ")}) order_candidates` : "";
      statements.push(db.table(fromExpression(entryTable)).insertUsing(
        ["id", "module_id", "parent_entry_id", "page_id", "remark", "create_fingerprint", "sort_order", "status", "revision", "created_at", "updated_at"],
        `select ?, ?, ?, ?, ?, ?, ${orderExpression}, ?, 1, ?, ?${source}`,
          id,
          module.id,
          parentId,
          pageId,
          remark ?? null,
          input.requestId === undefined ? null : fingerprint,
          ...(placeFirst ? [] : [sortOrder]),
          entryStatus,
          now,
          now,
          ...(placeFirst ? cmsRecordStatuses.flatMap((candidate) => [candidate, module.id]) : []),
          ...(includeCategoryRanks ? [module.id] : []),
        ).statement());
      statements.push(...markEntryLists(database, module.id, entryStatus === "active" ? [null, parentId] : [], [id]));
      try {
        await database.batch(statements);
      } catch (error) {
        const db = orm(database);
        const site = await db
          .table("config_records")
          .select("version")
          .where("key", cmsSiteConfigKey)
          .whereNull("deleted_at")
          .first<{ version: number }>();
        if (!site || Number(site.version) !== siteSnapshot.version) throw new CmsConflictError("CMS site changed; retry the operation");
        if (await entryLayoutChanged(database, module.id, entity)) throw new CmsConflictError("CMS entry storage changed; retry the operation");
        if (parentId && !(await readEntryRows(database, [parentId])).has(parentId)) throw new CmsConflictError("CMS parent entry changed");
        if (isDatabaseConstraintError(error, "unique")) {
          const retried = await replay();
          if (retried) return retried;
          throw new CmsConflictError(page ? "CMS page path already exists" : "CMS entry already exists");
        }
        throw error;
      }
      return required(await this.get(id));
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = uuid(idInput, "entryId");
      const current = await requireEntry(database, id);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      const parentId = input.parentEntryId === undefined ? current.parent_entry_id : await parentEntry(database, current.module_id, input.parentEntryId, id);
      const module = await requireModule(database, current.module_id);
      const storage = await readEntryStorage(database, module.id);
      const entity = storage?.layout;
      if (!entity) throw new CmsConflictError("CMS entity table is missing");
      const entryTable = fixedIdentifier(entity.table);
      const selfMove = parentId && parentId !== current.parent_entry_id && module.parent_key === module.key;
      if (selfMove) {
        const db = orm(database);
        const chain = await db
          .table("ancestors")
          .selectRaw(
            "max(case when id=? then 1 else 0 end) as reaches_entry,max(case when parent_entry_id is null then 1 else 0 end) as has_root",
          )
          .withRaw(
            `recursive ancestors(id,parent_entry_id) as (
                          select id,parent_entry_id from ${entryTable} where id=?
                          union select e.id,e.parent_entry_id from ${entryTable} e join ancestors a on e.id=a.parent_entry_id
                        )`,
          )
          .statement(parentId, id)
          .first<{ reaches_entry: number; has_root: number }>();
        if (chain?.reaches_entry || !chain?.has_root) throw new CmsConflictError("CMS entry parent cycle");
      }
      const nextStatus = input.status === undefined ? current.status : status(input.status);
      const now = new Date().toISOString();
      if (Number(current.revision) !== expected) throw new CmsConflictError("CMS entry revision conflict");
      const pageRemark = (input.page as { remark?: unknown } | null)?.remark;
      const remark = readPageRemark(input.remark === undefined ? pageRemark : input.remark);
      const pagePlan = await planEntryPage(database, module, current, input.page, nextStatus, now, id, expected, entryTable);
      if (remark !== undefined && pagePlan.pageId) {
        pagePlan.statements.push(orm(database).table("cms_pages").updateRaw("remark=?")
          .whereRaw(`id=? and exists (select 1 from ${entryTable} where id=? and revision=?)`)
          .statement(remark, pagePlan.pageId, id, expected));
      }
      const db = orm(database);
      const entryStatement = db
        .table(fromExpression(entryTable))
        .updateRaw("parent_entry_id=?,page_id=?,remark=?,sort_order=?,status=?,revision=revision+1,updated_at=?")
        .whereRaw(
          `id=? and revision=?${pagePlan.guardPage ? " and exists (select 1 from cms_pages where id=?)" : ""}`,
        )
        .statement(
          parentId,
          pagePlan.pageId,
          remark === undefined ? current.remark : remark,
          input.sortOrder === undefined ? current.sort_order : integer(input.sortOrder, "sortOrder", 0),
          nextStatus,
          now,
          id,
          expected,
          ...(pagePlan.guardPage ? [pagePlan.pageId] : []),
        );
      let written: { rowsWritten?: number } | undefined;
      try {
        const db = orm(database);
        const epoch = [db
          .table("cms_modules")
          .updateRaw("entry_epoch=entry_epoch+1")
          .whereRaw(
            `id=? and exists (select 1 from ${entryTable} where id=? and revision=?${pagePlan.guardPage ? " and exists (select 1 from cms_pages where id=?)" : ""})`,
          )
          .statement(module.id, id, expected, ...(pagePlan.guardPage ? [pagePlan.pageId] : []))];
        const parentGuard = parentId ? [await parentExistenceGuard(database, parentId, module.id)] : [];
        const orderChanged = input.sortOrder !== undefined && Number(input.sortOrder) !== current.sort_order;
        const members = new Set<string | null>();
        if (nextStatus !== current.status || (nextStatus === "active" && orderChanged)) members.add(null);
        if (nextStatus !== current.status || orderChanged || parentId !== current.parent_entry_id) {
          if (current.status === "active" && current.parent_entry_id) members.add(current.parent_entry_id);
          if (nextStatus === "active" && parentId) members.add(parentId);
        }
        const result = await database.batch([entryLayoutGuard(database, module.id, entity), ...markEntryLists(database, module.id, [...members], [id]), ...(selfMove ? [db.table().selectRaw("1 * (case when exists (select 1 from cms_modules where id=? and entry_epoch=?) then 1 else json_extract('parent chain changed', '$') end) as valid", module.id, module.entry_epoch).statement()] : []), ...parentGuard, ...pagePlan.statements, ...epoch, entryStatement]);
        written = result.at(-1);
      } catch (error) {
        if (await entryLayoutChanged(database, module.id, entity)) throw new CmsConflictError("CMS entry storage changed; retry the operation");
        if (selfMove && (await requireModule(database, module.id)).entry_epoch !== module.entry_epoch) throw new CmsConflictError("CMS entry parent chain changed");
        if (parentId && !(await readEntryRows(database, [parentId])).has(parentId)) throw new CmsConflictError("CMS parent entry changed");
        if (pagePlan.statements.length && isDatabaseConstraintError(error, "unique")) {
          throw new CmsConflictError("CMS page path already exists");
        }
        throw error;
      }
      if (!written?.rowsWritten) {
        const db = orm(database);
        if (!current.page_id && pagePlan.pageId) await db.table("cms_pages").where("id", pagePlan.pageId).delete().run();
        throw new CmsConflictError("CMS entry revision conflict");
      }
      return required(await this.get(id));
    },
    async reorder(input: EntryReorderInput) {
      return applyEntryReorder(database, input);
    },
    async copy(idInput: string, input: Record<string, unknown>) {
      void input;
      const source = await requireEntry(database, uuid(idInput, "entryId"));
      await requireOperationalSite(database, cmsSiteOwnerId);
      const module = await requireModule(database, source.module_id);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const storage = await readEntryStorage(database, module.id);
      const entity = storage?.layout;
      if (entity) {
        const site = await readCmsSiteLocales(database);
        if (!site) throw new CmsNotFoundError("CMS site not found");
        const pageId = await copyEntryPage(database, module, source, now, id);
        try {
          if (dependencies.translation) {
            await copyTranslationDocument(dependencies.translation, ownerTranslationKey("siteModuleEntry", source.id), ownerTranslationKey("siteModuleEntry", id));
          }
          await copyEntityEntry(database, entity, source, id, pageId, now, site.defaultLocale.toLowerCase());
        } catch (error) {
          const db = orm(database);
          const committed = await db
            .table(fromExpression(fixedIdentifier(entity.table)))
            .selectRaw("1 as present")
            .whereRaw("id=? and module_id=?")
            .statement(id, module.id)
            .first();
          if (committed) return required(await this.get(id));
          if (pageId) await db.table("cms_pages").where("id", pageId).delete().run();
          if (dependencies.translation) {
            await Promise.allSettled([dependencies.translation.clear({ key: ownerTranslationKey("siteModuleEntry", id) })]);
          }
          throw error;
        }
        return required(await this.get(id));
      }
      throw new CmsConflictError("CMS entity table is missing");
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = uuid(idInput, "entryId");
      const current = await requireEntry(database, id);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(expectedInput, "expectedRevision", 1);
      if (current.page_id) {
        const db = orm(database);
        const page = await db
          .table("cms_pages")
          .select("route_path")
          .where("id", current.page_id)
          .first<{ route_path: string }>();
        if (page?.route_path === "/") throw new CmsConflictError("CMS home page cannot be deleted");
      }
      const module = await requireModule(database, current.module_id);
      const storage = await readEntryStorage(database, module.id);
      const entity = storage?.layout;
      if (entity) {
        await deleteEntityEntry(database, entity, { entryId: id, moduleId: module.id, revision: expected, pageId: current.page_id, parentId: current.parent_entry_id, active: current.status === "active" });
        if (dependencies.translation) {
          await dependencies.translation.clear({ key: ownerTranslationKey("siteModuleEntry", id) });
        }
        return { id, moduleId: module.id, deleted: true as const };
      }
      throw new CmsConflictError("CMS entity table is missing");
    },
    async schema(moduleIdInput: string, options?: Readonly<{ openOnly?: boolean }>) {
      const moduleId = uuid(moduleIdInput, "moduleId");
      const db = orm(database);
      const module = await db
        .table("cms_modules")
        .select("id", "key", "name", "type")
        .where("id", moduleId)
        .first<{ id: string; key: string; name: string; type: CmsModuleKind }>();
      if (!module) throw new CmsNotFoundError("CMS module not found");
      const storage = await readEntryStorage(database, module.id);
      let descriptors: ReturnType<typeof fixedEntryFieldDescriptor>[];
      if (storage) {
        const fields = (storage.layout.schema).fields.filter((field) => !options?.openOnly || field.definition.visibility !== "private");
        const keys = [...new Set(fields.flatMap((field) => field.reference ? [field.reference] : []))];
        const references = new Map<string, string>();
        for (let offset = 0; offset < keys.length; offset += 100) {
          const chunk = keys.slice(offset, offset + 100);
          const db = orm(database);
          const rows = await db
            .table("cms_modules")
            .selectRaw("id,key")
            .whereRaw("key in (select value from json_each(?))", JSON.stringify(chunk))
            .getResult<{ id: string; key: string }>();
          for (const row of rows.results) references.set(row.key, row.id);
        }
        descriptors = fields.map((field, index) => fixedEntryFieldDescriptor(field, index, field.reference ? references.get(field.reference) : undefined));
      } else {
        descriptors = [];
      }
      const summaryOf = (kind: CmsSummaryRole) => descriptors
        .filter((field) => summaryFieldMatches[kind](field))
        .map((field) => ({ key: field.key, label: field.label, type: field.type, ...(field.referenceModuleId ? { referenceModuleId: field.referenceModuleId } : {}) }));
      const summary = {
        title: summaryOf("title"),
        image: summaryOf("image"),
      } satisfies Record<CmsSummaryRole, ReturnType<typeof summaryOf>>;
      return {
        module: { id: module.id, key: module.key, name: module.name, type: module.type },
        searchable: descriptors.some((field) => field.searchable),
        summary,
        columns: descriptors.map((field) => ({
          key: field.key,
          label: field.label,
          type: field.type,
          ...(field.referenceModuleId ? { referenceModuleId: field.referenceModuleId } : {}),
          ...(field.valueSchema ? { valueSchema: field.valueSchema } : {}),
          order: field.order,
          sortable: field.sortable,
        })),
        filters: descriptors.filter((field) => field.filterable).map((field) => ({
          key: field.key,
          label: field.label,
          type: field.type,
          ...(field.referenceModuleId ? { referenceModuleId: field.referenceModuleId } : {}),
          order: field.order,
          control: field.control,
          operators: field.operators,
          ...(field.options?.length ? { options: field.options } : {}),
        })),
        fields: descriptors,
      };
    },
    async query(moduleIdInput: string, input: Record<string, unknown>, options?: Readonly<{ openOnly?: boolean; publicAccess?: boolean; deferTranslation?: boolean; includeHasMore?: boolean }>) {
      const moduleId = uuid(moduleIdInput, "moduleId");
      const includeHasMore = options?.includeHasMore === true;
      const ids = input.listIds;
      const scope = input.list === "module" ? "" : typeof input.list === "string" ? input.list : undefined;
      const module = await readQueryModule(database, moduleId, ids ? undefined : scope, scope !== undefined);
      if (options?.publicAccess) assertOpenModuleVisibility(module);
      const parent = listParent(input);
      if (ids !== undefined && (!parent || !Array.isArray(ids) || !ids.length || ids.length > 100)) throw new CmsValidationError("Invalid child list slice");
      if (!module) throw new CmsNotFoundError("CMS module not found");
      const siteLocales = await readCmsSiteLocales(database, undefined, dependencies.cache);
      const site = siteLocales ? { default_locale: siteLocales.defaultLocale, supported_locales: JSON.stringify(siteLocales.supportedLocales) } : undefined;
      if (!site) throw new CmsNotFoundError("CMS site not found");
      const locale = typeof input.locale === "string" ? readQueryLocale(input.locale) : site.default_locale;
      const openField = options?.publicAccess === true || options?.openOnly === true;
      const entityLayout = module.entity_active ? parseEntityLayout(module.fixed_schema_json, module.key) : undefined;
      if (entityLayout) {
        const page = integer(input.page ?? 1, "page", 1);
        const pageSize = Math.min(100, integer(input.pageSize ?? 20, "pageSize", 1));
        let cachedPage;
        if (parent && Array.isArray(ids)) {
          const slice = [...new Set(ids.map(id => uuid(id, "entryId")))];
          const hydrated = await hydrateListSlice(database, module.pending_entries ? undefined : dependencies.cache, { moduleId, parentId: parent }, entityLayout, slice);
          cachedPage = { ...hydrated, page, pageSize, total: hydrated.rows.length, hasMore: false };
        } else if (parent !== undefined && dependencies.cache) {
          cachedPage = await readListPage(database, dependencies.cache, { moduleId, parentId: parent }, module, entityLayout, page, pageSize, input.includeTotal !== false);
        }
        const query = parent === undefined ? input : { ...input, filters: parent ? [{ field: "parentEntryId", operator: "eq", value: parent }] : [],
          sort: { field: "sortOrder", direction: "desc", createdAtDirection: JSON.parse(module.fixed_schema_json).listCreatedAt ?? "asc" } };
        const result = cachedPage ?? await queryEntityRows(database, entityLayout, moduleId, { ...query, locale, includeHasMore }, { openOnly: openField, defaultLocale: site.default_locale, module });
        const discover = readFieldRefDiscover(input.discoverRefs);
        const fieldKeys = Array.isArray(input.fieldKeys) ? [...new Set(input.fieldKeys.filter((key): key is string => typeof key === "string"))] : undefined;
        const pageResult = await pageFixedEntries(database, entityLayout.schema, result.rows, locale, site.default_locale, moduleId, module.key, {
          decodedSource: cachedPage?.source, openOnly: openField, discover, fieldKeys, plainDocuments: input.plainDocuments === true, translation: dependencies.translation, entityLayout, deferTranslation: options?.deferTranslation, publicAccess: options?.publicAccess,
        });
        return { items: pageResult.items, total: result.total, page: result.page, pageSize: result.pageSize,
          ...(includeHasMore ? { hasMore: result.hasMore } : {}),
          translationComplete: pageResult.complete, ...(pageResult.discoveredRefs ? { discoveredRefs: pageResult.discoveredRefs } : {}),
          ...("deferredTranslation" in pageResult && pageResult.deferredTranslation ? { deferredTranslation: pageResult.deferredTranslation } : {}) };
      }
      return { items: [], total: 0, page: integer(input.page ?? 1, "page", 1), pageSize: integer(input.pageSize ?? 20, "pageSize", 1),
        ...(includeHasMore ? { hasMore: false } : {}),
        translationComplete: true, ...(input.discoverRefs ? { discoveredRefs: [] } : {}) };
    },
    async resolveEditor(_siteIdInput: string | undefined, input: Record<string, unknown>): Promise<CmsEntryEditorResolveItem[]> {
      await requireOperationalSite(database);
      const site = { id: cmsSiteOwnerId };
      if (!site) throw new CmsNotFoundError("CMS site not found");
      const requested = editorEntryRefs(input.entries);
      const keys = [...new Set(requested.flatMap((item) => item.moduleKey ? [item.moduleKey] : []))];
      const db = orm(database);
      const modules = keys.length
        ? await db
          .table("cms_modules")
          .select("id", "key", "type", "route_prefix")
          .whereIn("key", keys)
          .getResult<{ id: string; key: string; type: CmsModuleKind; route_prefix: string }>()
        : { results: [] as Array<{ id: string; key: string; type: CmsModuleKind; route_prefix: string }> };
      const moduleByKey = new Map(modules.results.map((row) => [row.key, row]));
      const ids = [...new Set(requested.map((item) => item.id))];
      const rows = { results: [...(await readEntryRows(database, ids)).values()] as EntryRow[] };
      const entryById = new Map(rows.results.map((row) => [row.id, row]));
      const bareModuleIds = [...new Set(requested.flatMap((item) => {
        if (item.moduleKey) return [];
        const entry = entryById.get(item.id);
        return entry ? [entry.module_id] : [];
      }))];
      const bareModules = bareModuleIds.length
        ? await db
          .table("cms_modules")
          .select("id", "key", "type", "route_prefix")
          .whereIn("id", bareModuleIds)
          .getResult<{ id: string; key: string; type: CmsModuleKind; route_prefix: string }>()
        : { results: [] as Array<{ id: string; key: string; type: CmsModuleKind; route_prefix: string }> };
      const moduleById = new Map(bareModules.results.map((row) => [row.id, row]));
      const matched = requested.flatMap((item) => {
        const entry = entryById.get(item.id);
        if (!entry) return [];
        const module = item.moduleKey ? moduleByKey.get(item.moduleKey) : moduleById.get(entry.module_id);
        if (!module || entry.module_id !== module.id) return [];
        return [{ module, entry }];
      });
      const matchedModules = [...new Map(matched.map((item) => [item.module.id, item.module])).values()];
      const layouts = new Map(await Promise.all(matchedModules.map(async (module) => [module.id, await readEntryStorage(database, module.id)] as const)));
      const summaries = new Map<string, ReturnType<typeof entitySummary>>();
      for (const module of matchedModules) {
        const fixed = layouts.get(module.id);
        if (!fixed) continue;
        const ids = matched.filter((item) => item.module.id === module.id).map((item) => item.entry.id);
        const summaryFields = (fixed.layout.schema).fields.filter(field => {
          if (field.definition.summary) return true;
          const behavior = cmsValueBehavior(field.type);
          return behavior && cmsEmbedFact(behavior.embed).inline;
        });
        if (!summaryFields.length) continue;
        const fieldKeys = summaryFields.map(field => field.key);
        const items = (await readEntityFields(database, fixed.layout, ids, fieldKeys)).items;
        for (const id of ids) {
          const values = items.get(id) ?? {};
          summaries.set(id, entitySummary(summaryFields, values));
        }
      }
      const pages = await pagesForRows(database, matched.map((item) => item.entry));
      const imageUrls = await editorSummaryImageUrls(
        database,
        [...summaries.values()].flatMap((summary) => summary.image ? [summary.image.assetId] : []),
        dependencies.publicStorageBase,
      );
      return matched.map(({ module, entry }) => {
        const summary = summaries.get(entry.id);
        const page = pages.get(entry.id);
        const href = cmsModuleKindEntryPage(module.type) === "required"
          ? page?.fullPath ?? joinRoutePath(module.route_prefix, `/${entry.id}`)
          : undefined;
        const imageUrl = summary?.image ? imageUrls.get(summary.image.assetId) : undefined;
        const remark = entry.remark ?? page?.remark;
        return {
          reference: formatModuleReference(module.key),
          id: String(entry.id),
          ...(summary?.title ? { title: summary.title } : {}),
          ...(summary?.image ? { image: { assetId: summary.image.assetId, ...(imageUrl ? { url: imageUrl } : {}) } } : {}),
          ...(href ? { href } : {}),
          ...(remark ? { remark } : {}),
          ...(summary?.link ? { link: summary.link } : {}),
        };
      });
    },
  };
}

function fixedIdentifier(name: string) { return `"${name.replaceAll('"', '""')}"`; }

async function copyEntityEntry(database: Database, layout: import("./entity-layout.ts").EntityLayout, source: EntryRow, id: string, pageId: string | null, now: string, sourceLocale: string) {
  const table = fixedIdentifier(layout.table);
  const columns = layout.fields.flatMap(({ column }) => column ? [fixedIdentifier(column)] : []);
  const suffix = columns.length ? `,${columns.join(",")}` : "";
  const db = orm(database);
  const guard = db.table().selectRaw(`1 * (case when exists (select 1 from ${table} where id=? and module_id=? and revision=?) then 1 else json_extract('entry changed', '$') end) as valid`).statement(source.id, source.module_id, source.revision);
  const parentGuard = source.parent_entry_id ? [await parentExistenceGuard(database, source.parent_entry_id, source.module_id)] : [];
  const insert = db
    .table(fromExpression(table))
    .insertUsing(
      [
        "id",
        "module_id",
        "parent_entry_id",
        "page_id",
        "remark",
        "sort_order",
        "status",
        "revision",
        "created_at",
        "updated_at",
        "translation_generation",
        "translation_applied",
        ...layout.fields.map(({ column }) => column),
      ],
      `select ?,module_id,parent_entry_id,?,remark,sort_order,status,1,?,?,?,0${suffix} from ${table} where id=? and revision=?`,
    )
    .statement(
      id,
      pageId,
      now,
      now,
      layout.fields.some(({ field }) => field.locale) ? 1 : 0,
      source.id,
      source.revision,
    );
  const search = db
    .table("cms_index_search")
    .insertUsing(
      ["owner_id", "locale", "field_key", "position", "search_text"],
      "select ?,locale,field_key,position,search_text from cms_index_search where owner_id=? and locale=?",
      id,
      source.id,
      sourceLocale,
    )
    .statement();
  const references = db
    .table("cms_index_references")
    .insertUsing(
      [
        "owner_type",
        "owner_id",
        "field_key",
        "locale",
        "path",
        "resource_type",
        "resource_id",
        "reference_key",
      ],
      "select owner_type,?,field_key,locale,path,resource_type,resource_id,reference_key from cms_index_references where owner_type='siteModuleEntry' and owner_id=? and locale=?",
      id,
      source.id,
      sourceLocale,
    )
    .statement();
  const pageTranslation = pageId ? [prepareCmsTranslationSource(database, {
    key: pageDetailBase(cmsSiteOwnerId, source.module_id, id), owner: "page", id: pageId, revision: 1,
    copyKey: pageDetailBase(cmsSiteOwnerId, source.module_id, source.id),
  })] : [];
  await database.batch([entryLayoutGuard(database, source.module_id, layout), guard, ...parentGuard, insert, ...pageTranslation, search, references, ...markEntryLists(database, source.module_id, source.status === "active" ? [null, source.parent_entry_id] : [], [id]), db
    .table("cms_modules")
    .where("id", source.module_id)
    .update({ entry_epoch: increment("entry_epoch", 1) })
    .statement()]);
}

function entryLayoutGuard(database: Database, moduleId: string, layout: EntityLayout) {
  const state = entryStoragePredicate(layout);
  const db = orm(database);
  return db.table().selectRaw(`1 * (case when exists (select 1 from cms_modules where id=? and ${state.sql}) then 1 else json_extract('entry layout changed' || coalesce((select max(id) from cms_modules), ''), '$') end) as valid`).statement(moduleId, ...state.values);
}

function entryStoragePredicate(layout: EntityLayout) {
  return { sql: `${entityTableExistsSql()} and ${entryDefinitionsMatchSql}`, values: [JSON.stringify(layout.schema.fields.map(field => field.definition))] };
}

async function entryLayoutChanged(database: Database, moduleId: string, layout: EntityLayout) {
  const state = entryStoragePredicate(layout);
  const db = orm(database);
  return !await db
    .table("cms_modules")
    .selectRaw("1 as present")
    .whereRaw(`id=? and ${state.sql}`)
    .statement(moduleId, ...state.values)
    .first();
}

type EntryRow = Readonly<{
  id: string;
  module_id: string;
  parent_entry_id: string | null;
  page_id: string | null;
  remark: string | null;
  sort_order: number;
  status: CmsRecordStatus;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type ModuleRecord = Readonly<{
  id: string;
  parent_key: string | null;
  entry_epoch: number;
  key: string;
  type: CmsModuleKind;
  route_prefix: string;
  default_template_key: string | null;
  fixed_schema_json: string;
}>;

type PageRow = Readonly<{
  id: string;
  route_key: string;
  route_path: string;
  template_key: string;
  include_in_sitemap: number;
  status: CmsRecordStatus;
  remark: string | null;
}>;

type EntryPage = Readonly<{
  id: string;
  routeKey: string;
  fullPath: string;
  templateKey: string;
  includeInSitemap: boolean;
  status: CmsRecordStatus;
  remark: string | null;
}>;

type PageWrite = Readonly<{
  routeKey: string;
  templateKey: string;
  remark?: string | null;
}>;

function displayField(schema: ModelFields) {
  return schema.fields.find(field => field.definition.summary === "title") ?? schema.fields.find(field => field.definition.displayName === true);
}

async function presentEntityList(database: Database, rows: readonly (EntryRow & { display_value?: unknown })[], title: ModelField | undefined) {
  const displays = new Map<string, string | null>();
  if (title) {
    for (const row of rows) {
      const value = decodeEntityValue(title, row.display_value);
      if (typeof value === "string") displays.set(row.id, value);
    }
  }
  return presentEntryList(database, rows, displays);
}

async function toEntries(database: Database, rows: readonly EntryRow[]) {
  const displays = new Map<string, string | null>();
  const layouts = new Map(await Promise.all([...new Set(rows.map((row) => row.module_id))].map(async (id) => {
    return [id, await readEntryStorage(database, id)] as const;
  })));
  for (const [moduleId, storage] of layouts) {
    if (!storage) continue;
    const field = displayField(storage.layout.schema);
    const ids = rows.filter((row) => row.module_id === moduleId).map((row) => row.id);
    if (!field) continue;
    const fixed = await readEntityFields(database, storage.layout, ids, [field.key]);
    for (const [id, values] of fixed.items) {
      const value = ownFieldValue(values, field.key);
      if (typeof value === "string") displays.set(id, value);
    }
  }
  return presentEntryList(database, rows, displays);
}

async function presentEntryList(database: Database, rows: readonly EntryRow[], displays: ReadonlyMap<string, string | null>) {
  const pages = await pagesForRows(database, rows);
  return rows.map((row) => presentEntry(row, displays.get(row.id) ?? null, pages.get(row.id) ?? null));
}

async function toEntry(database: Database, row: EntryRow) {
  const [entry] = await toEntries(database, [row]);
  return entry!;
}

function presentEntry(row: EntryRow, display: string | null, page: EntryPage | null) {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    moduleId: row.module_id,
    parentEntryId: row.parent_entry_id,
    sortOrder: Number(row.sort_order),
    status: row.status,
    revision: Number(row.revision),
    display,
    remark: row.remark ?? page?.remark ?? null,
    page,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function requireModule(database: Database, moduleIdInput: string) {
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .select(
      "id",
      "key",
      "parent_key",
      "entry_epoch",
      "type",
      "route_prefix",
      "default_template_key",
      "fixed_schema_json",
    )
    .where("id", uuid(moduleIdInput, "moduleId"))
    .first<ModuleRecord>();
  if (!module) throw new CmsNotFoundError("CMS module not found");
  return module;
}

async function requireEntry(database: Database, id: string) {
  const row = (await readEntryRows(database, [id])).get(id) as EntryRow | undefined;
  if (!row) throw new CmsNotFoundError("CMS entry not found");
  return row;
}

async function planEntryPage(
  database: Database,
  module: ModuleRecord,
  current: EntryRow,
  value: unknown,
  entryStatus: CmsRecordStatus,
  now: string,
  entryId: string,
  expectedRevision: number,
  entryTable: string,
): Promise<{ pageId: string | null; statements: DatabaseStatement[]; guardPage: boolean }> {
  if (cmsModuleKindEntryPage(module.type) === "forbidden") {
    if (value != null) throw new CmsValidationError("Model entries cannot declare a page");
    return { pageId: current.page_id, statements: [], guardPage: false };
  }
  if (value == null) {
    if (current.page_id && entryStatus !== current.status) {
      return {
        pageId: current.page_id,
        statements: [syncPageStatus(database, current.page_id, entryStatus, now, entryId, expectedRevision, entryTable)],
        guardPage: true,
      };
    }
    return { pageId: current.page_id, statements: [], guardPage: false };
  }
  const page = pageInput(value, entryId);
  const locales = await readCmsSiteLocales(database);
  if (locales) assertEnabledLocaleSegment(joinRoutePath(module.route_prefix, page.routeKey), locales.supportedLocales);
  if (current.page_id) {
    return {
      pageId: current.page_id,
      statements: [await updatePage(database, module, current.page_id, page, entryStatus, now, entryId, expectedRevision, entryTable)],
      guardPage: true,
    };
  }
  const inserted = pageInsertStatement(database, module, page, entryStatus, now, "{}", entryId, expectedRevision, entryTable);
  return { pageId: inserted.id, statements: [inserted.statement], guardPage: true };
}

async function copyEntryPage(database: Database, module: ModuleRecord, source: EntryRow, now: string, entryId: string) {
  if (!source.page_id) return null;
  const db = orm(database);
  const page = await db
    .table("cms_pages")
    .select("id", "route_key", "route_path", "template_key", "status", "content_json", "remark")
    .where("id", source.page_id)
    .first<PageRow & { content_json: string }>();
  if (!page) return null;
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let copiedId: string;
    try {
      copiedId = await insertPage(database, module, {
        routeKey: page.route_key === `/${source.id}` ? `/${entryId}` : copiedRouteKey(page.route_key),
        templateKey: page.template_key,
        remark: page.remark,
      }, source.status, now, page.content_json);
    } catch (error) {
      lastError = error;
      if (!(error instanceof CmsConflictError)) throw error;
      continue;
    }
    try {
      await createCmsSeoService(database).copyPage(page.id, copiedId);
      await copyPageContentLocales(database, page.id, copiedId);
      return copiedId;
    } catch (error) {
      await db.table("cms_pages").where("id", copiedId).delete().run();
      throw error;
    }
  }
  throw lastError;
}

function pageInsertStatement(
  database: Database,
  module: ModuleRecord,
  page: PageWrite,
  entryStatus: CmsRecordStatus,
  now: string,
  contentJson: string,
  entryId: string,
  expectedRevision: number,
  entryTable: string,
) {
  const id = crypto.randomUUID();
  const path = joinRoutePath(module.route_prefix, page.routeKey);
  assertPublicRouteSegment(path);
  const db = orm(database);
  return {
    id,
    statement: db
      .table("cms_pages")
      .insertUsing(
        [
          "id",
          "module_id",
          "route_prefix",
          "route_key",
          "route_path",
          "template_key",
          "content_json",
          "status",
          "remark",
          "created_at",
          "updated_at",
        ],
        `select ?,?,?,?,?,?,?,?,?,?,? where exists (select 1 from ${entryTable} where id=? and revision=?)`,
      )
      .statement(
        id,
        module.id,
        module.route_prefix,
        page.routeKey,
        path,
        page.templateKey,
        contentJson,
        entryStatus,
        page.remark ?? null,
        now,
        now,
        entryId,
        expectedRevision,
      ),
  };
}

async function insertPage(
  database: Database,
  module: ModuleRecord,
  page: PageWrite,
  entryStatus: CmsRecordStatus,
  now: string,
  contentJson: string,
) {
  const id = crypto.randomUUID();
  const path = joinRoutePath(module.route_prefix, page.routeKey);
  assertPublicRouteSegment(path);
  const locales = await readCmsSiteLocales(database);
  if (locales) assertEnabledLocaleSegment(path, locales.supportedLocales);
  try {
    const db = orm(database);
    await db
      .table("cms_pages")
      .insert({
        id,
        module_id: module.id,
        route_prefix: module.route_prefix,
        route_key: page.routeKey,
        route_path: path,
        template_key: page.templateKey,
        content_json: contentJson,
        status: entryStatus,
        remark: page.remark ?? null,
        created_at: now,
        updated_at: now,
      })
      .run();
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("CMS page path already exists");
    throw error;
  }
  return id;
}

async function updatePage(
  database: Database,
  module: ModuleRecord,
  pageId: string,
  page: PageWrite,
  entryStatus: CmsRecordStatus,
  now: string,
  entryId: string,
  expectedRevision: number,
  entryTable: string,
) {
  const path = joinRoutePath(module.route_prefix, page.routeKey);
  assertPublicRouteSegment(path);
  const locales = await readCmsSiteLocales(database);
  if (locales) assertEnabledLocaleSegment(path, locales.supportedLocales);
  const db = orm(database);
  const currentPage = await db
    .table("cms_pages")
    .select("route_path", "remark")
    .where("id", pageId)
    .first<{ route_path: string; remark: string | null }>();
  if (currentPage?.route_path === "/" && path !== "/") throw new CmsConflictError("CMS home page cannot be deleted");
  const remark = page.remark === undefined ? currentPage?.remark ?? null : page.remark;
  return db
    .table("cms_pages")
    .updateRaw(
      "route_prefix=?,route_key=?,route_path=?,template_key=?,status=?,remark=?,updated_at=?",
    )
    .whereRaw(`id=? and exists (select 1 from ${entryTable} where id=? and revision=?)`)
    .statement(
      module.route_prefix,
      page.routeKey,
      path,
      page.templateKey,
      entryStatus,
      remark,
      now,
      pageId,
      entryId,
      expectedRevision,
    );
}

function syncPageStatus(
  database: Database,
  pageId: string,
  entryStatus: CmsRecordStatus,
  now: string,
  entryId: string,
  expectedRevision: number,
  entryTable: string,
) {
  const db = orm(database);
  return db
    .table("cms_pages")
    .updateRaw("status=?,updated_at=?")
    .whereRaw(`id=? and exists (select 1 from ${entryTable} where id=? and revision=?)`)
    .statement(entryStatus, now, pageId, entryId, expectedRevision);
}

function pageInput(value: unknown, entryId: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("Invalid page");
  const record = value as Record<string, unknown>;
  const raw = typeof record.routeKey === "string" ? record.routeKey.trim() : "";
  const templateKey = text(record.templateKey, "templateKey", 128)!;
  if (templateKey === errorTemplateKey) throw new CmsValidationError("The error template cannot be used by a page");
  return {
    routeKey: raw ? normalizeRouteKey(raw) : normalizeRouteKey(`/${entryId}`),
    templateKey,
    remark: readPageRemark(record.remark),
  };
}

function readPageRemark(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new CmsValidationError("Invalid remark");
  const remark = value.trim();
  if (!remark) return null;
  if (remark.length > 500) throw new CmsValidationError("Invalid remark");
  return remark;
}

function normalizeRouteKey(value: unknown) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) throw new CmsValidationError("Route key is required");
  const withLeadingSlash = raw.startsWith("/") ? raw : `/${raw}`;
  const collapsed = withLeadingSlash.replace(/\/+/g, "/");
  const key = collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
  if (key.length > 255) throw new CmsValidationError("Invalid routeKey");
  if (key === "/") return "/";
  if (
    key.endsWith("/") ||
    key.includes("?") ||
    key.includes("#") ||
    key.includes("..") ||
    key.split("/").filter(Boolean).some((part) => !/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(part))
  ) {
    throw new CmsValidationError("Invalid routeKey");
  }
  return key;
}

function copiedRouteKey(routeKey: string) {
  const suffix = `copy-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
  if (routeKey === "/") return `/${suffix}`;
  const stem = routeKey.slice(0, 255 - suffix.length - 1).replace(/-+$/g, "");
  return normalizeRouteKey(`${stem}-${suffix}`);
}

async function pagesForRows(database: Database, rows: readonly EntryRow[]) {
  const result = new Map<string, EntryPage | null>();
  const pageIds = [...new Set(rows.flatMap((row) => row.page_id ? [row.page_id] : []))];
  const pages = await loadPages(database, pageIds);
  for (const row of rows) {
    const page = row.page_id ? pages.get(row.page_id) : undefined;
    result.set(row.id, page ? presentPage(page) : null);
  }
  return result;
}

async function loadPages(database: Database, ids: readonly string[]) {
  const pages = new Map<string, PageRow>();
  if (!ids.length) return pages;
  const db = orm(database);
  const found = await db
    .table("cms_pages")
    .as("page")
    .selectRaw(
      "page.id, page.route_key, page.route_path, page.template_key, coalesce(seo.include_in_sitemap, 1) as include_in_sitemap, page.status, page.remark",
    )
    .joinRaw("left join cms_seo_pages seo on seo.page_id=page.id")
    .whereRaw("page.id in (select value from json_each(?))", JSON.stringify(ids))
    .getResult<PageRow>();
  for (const page of found.results) pages.set(page.id, page);
  return pages;
}

function presentPage(page: PageRow): EntryPage {
  return {
    id: page.id,
    routeKey: page.route_key,
    fullPath: page.route_path,
    templateKey: page.template_key,
    includeInSitemap: Number(page.include_in_sitemap) === 1,
    status: page.status,
    remark: page.remark?.trim() ? page.remark.trim() : null,
  };
}

async function parentEntry(database: Database, moduleId: string, value: unknown, selfId: string | null) {
  if (value == null || value === "") return null;
  const parentId = uuid(value, "parentEntryId");
  if (parentId === selfId) throw new CmsConflictError("CMS entry cannot parent itself");
  const owner = await declaredParent(database, moduleId);
  if (!owner) throw new CmsNotFoundError("CMS module not found");
  if (!owner.parent_key) throw new CmsValidationError("This module does not allow parent entries");
  const db = orm(database);
  if (!owner.key || !owner.entity_active || !await db
    .table(fromExpression(fixedIdentifier("cms_entry_" + owner.key)))
    .selectRaw("1 as present")
    .whereRaw("id=? and module_id=?")
    .statement(parentId, owner.id)
    .first()) {
    throw new CmsNotFoundError("CMS parent entry not found");
  }
  return parentId;
}

function declaredParent(database: Database, moduleId: string) {
  const db = orm(database);
  return db
    .table("cms_modules")
    .as("m")
    .selectRaw(`m.parent_key,p.id,p.key,${entityTableExistsSql("p")} as entity_active`)
    .joinRaw("left join cms_modules p on p.key=m.parent_key")
    .whereRaw("m.id=?")
    .statement(moduleId)
    .first<{
      parent_key: string | null;
      id: string | null;
      key: string | null;
      entity_active: number;
    }>();
}

async function parentExistenceGuard(database: Database, parentId: string, childModuleId: string) {
  const owner = await declaredParent(database, childModuleId);
  if (!owner?.key || !owner.entity_active) throw new CmsConflictError("CMS parent entry changed");
  const table = fixedIdentifier("cms_entry_" + owner.key);
  const db = orm(database);
  return db.table().selectRaw(`1 * (case when exists (select 1 from ${table} where id=? and module_id=?) and exists (select 1 from cms_modules where id=? and parent_key=?) then 1 else json_extract('parent entry changed', '$') end) as valid`).statement(parentId, owner.id, childModuleId, owner.key);
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("CMS entry result is missing");
  return value;
}

type FieldRefDiscover = Readonly<{
  embeds: ReadonlySet<string>;
  matches: (reference: string) => boolean;
}>;

function readFieldRefDiscover(value: unknown): FieldRefDiscover | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { embeds?: unknown; matches?: unknown };
  if (!(record.embeds instanceof Set) || typeof record.matches !== "function") return undefined;
  return { embeds: record.embeds as ReadonlySet<string>, matches: record.matches as (reference: string) => boolean };
}

function readQueryLocale(value: string) {
  try {
    return normalizeTranslationLocale(value);
  } catch (error) {
    if (error instanceof TranslationValidationError) return value.trim().toLowerCase();
    throw error;
  }
}

function richListFields(fields: readonly { key: string; type: string }[], values: Record<string, unknown>) {
  const listed = { ...values };
  for (const field of fields) {
    if (field.type !== "rich" || !Object.hasOwn(listed, field.key)) continue;
    const text = richDocumentText(listed[field.key]);
    listed[field.key] = text ? { content: [{ type: "text", text, styles: {} }], references: [] } : { content: [], references: [] };
  }
  return listed;
}

export async function pageFixedEntries(
  database: Database,
  schema: ModelFields,
  entries: readonly Record<string, unknown>[],
  locale: string,
  defaultLocale: string,
  moduleId: string,
  moduleKey: string,
  options: Readonly<{ decodedSource?: Map<string, Record<string, unknown>>; openOnly?: boolean; discover?: FieldRefDiscover; fieldKeys?: readonly string[]; plainDocuments?: boolean; translation?: Translation; entityLayout?: EntityLayout; deferTranslation?: boolean; publicAccess?: boolean }> = {},
) {
  if (!entries.length) return { items: [], complete: true, ...(options.discover ? { discoveredRefs: [] as { reference: string; id: string }[] } : {}) };
  const layout = options.entityLayout;
  if (!layout) throw new Error("CMS entity layout is required");
  const ids = entries.map((entry) => String(entry.id));
  const requested = options.fieldKeys ? new Set(options.fieldKeys) : undefined;
  const fields = schema.fields.filter((field) => (!requested || requested.has(field.key)) && (!options.openOnly || field.definition.visibility !== "private"));
  const translationSchema = options.entityLayout && fields.length !== schema.fields.length ? { ...schema, fields } : schema;
  const source = options.decodedSource ?? new Map(entries.map(entry => [String(entry.id), decodeEntityFields(layout, entry)]));
  const sourceReady = new Map(entries.map(entry => [String(entry.id), Number(entry.translation_generation) === Number(entry.translation_applied)]));
  const defer = options.deferTranslation === true && locale !== defaultLocale && Boolean(options.translation);
  const direct = !defer && locale !== defaultLocale && options.translation;
  const readTranslations = () => readFixedTranslations(options.translation, translationSchema, "siteModuleEntry", source, locale, {
    partialSource: translationSchema !== schema,
    sourceReady,
    publicOnly: options.publicAccess,
  });
  const translated = direct ? await readTranslations() : undefined;
  const states = translated?.states ?? new Map([...source].map(([id, values]) => {
    const complete = locale === defaultLocale || !Object.keys(fixedTranslationSource(translationSchema, values)).length;
    return [id, { stale: false, complete, usable: complete }];
  }));
  const effective = translated?.items ?? source;
  const discovered = options.discover ? discoverFixedRefs(ids, fields, source, effective, options.discover) : undefined;
  const pages = await pagesForRows(database, entries.map((entry) => ({
    id: String(entry.id), module_id: moduleId, parent_entry_id: entry.parent_entry_id == null ? null : String(entry.parent_entry_id),
    page_id: entry.page_id == null ? null : String(entry.page_id), remark: typeof entry.remark === "string" ? entry.remark : null, sort_order: Number(entry.sort_order ?? 0),
    status: entry.status === "inactive" ? "inactive" : "active", revision: Number(entry.revision ?? 0),
    created_at: String(entry.created_at ?? ""), updated_at: String(entry.updated_at ?? ""),
  })));
  const project = (valuesById: ReadonlyMap<string, Record<string, unknown>>, stateById: ReadonlyMap<string, { stale: boolean; complete: boolean }>) => entries.map((entry) => {
    const id = String(entry.id);
    const available = valuesById.get(id) ?? {};
    const values = Object.fromEntries(fields.filter((field) => Object.hasOwn(available, field.key)).map((field) => [field.key, available[field.key]]));
    const listed = options.plainDocuments ? richListFields(fields, values) : values;
    const summary = entitySummary(fields, values);
    return {
      id: entry.id, status: entry.status, parentEntryId: entry.parent_entry_id ?? null, sortOrder: Number(entry.sort_order),
      ...(options.openOnly ? {} : { remark: entry.remark ?? pages.get(id)?.remark ?? null }),
      ...(entry.has_children === undefined ? {} : { hasChildren: Number(entry.has_children) === 1 }),
      createdAt: entry.created_at, stale: stateById.get(id)?.stale ?? false, fields: listed, moduleKey,
      presentation: { ...summary, title: summary.title || presentationTitle(values, id) },
      page: options.openOnly && pages.has(id) ? { ...pages.get(id)!, remark: null } : pages.get(id) ?? null,
    };
  });
  const completeFor = (stateById: ReadonlyMap<string, { complete: boolean }>) =>
    (locale === defaultLocale || source.size === ids.length) && [...stateById.values()].every((state) => state.complete);
  return {
    complete: completeFor(states),
    ...(discovered ? { discoveredRefs: discovered } : {}),
    items: project(effective, states),
    ...(defer ? { deferredTranslation: async () => {
      const overlay = await readTranslations();
      return {
        items: project(overlay.items, overlay.states),
        complete: completeFor(overlay.states),
        ...(options.discover ? { discoveredRefs: discoverFixedRefs(ids, fields, source, overlay.items, options.discover) } : {}),
      };
    } } : {}),
  };
}

function discoverFixedRefs(
  ids: readonly string[],
  fields: readonly ModelField[],
  source: ReadonlyMap<string, Record<string, unknown>>,
  effective: ReadonlyMap<string, Record<string, unknown>>,
  discover: FieldRefDiscover,
) {
  const discovered = new Map<string, { reference: string; id: string }>();
  for (const id of ids) for (const field of fields) {
    for (const value of [ownFieldValue(source.get(id), field.key), ownFieldValue(effective.get(id), field.key)]) {
      for (const ref of collectKnownFieldRefs(value, field.type, discover.embeds, discover.matches)) {
        discovered.set(`${ref.reference}\0${ref.id}`, ref);
      }
    }
  }
  return [...discovered.values()];
}

function fixedEntryFieldDescriptor(field: ModelField, order: number, referenceModuleId?: string) {
  const provider = cmsFieldType(field.type);
  const behavior = cmsValueBehavior(field.type);
  const options = behavior?.optionSchema ? readSelectOptions(field.definition) : [];
  const valueSchema = readStructuredValueSchema(field.type, field.definition);
  return {
    key: field.key,
    label: field.definition.label ?? field.key,
    type: provider.name,
    control: provider.control,
    operators: [...provider.operators],
    filterable: provider.operators.some((operator) => operator !== "exists"),
    sortable: true,
    searchable: isModelFieldSearchable(field),
    localized: field.locale,
    displayName: field.definition.summary === "title",
    repeatable: field.many,
    referenceModuleId: referenceModuleId ?? null,
    ...(options.length ? { options } : {}),
    ...(valueSchema ? { valueSchema } : {}),
    order,
  };
}

function readStructuredValueSchema(type: string, validation: unknown) {
  if (!cmsValueBehavior(type)?.structuredRoot) return undefined;
  let parsed = validation;
  if (typeof validation === "string") {
    try {
      parsed = JSON.parse(validation);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return (parsed as { type?: unknown }).type === type ? parsed : undefined;
}

function readSelectOptions(validation: unknown) {
  let parsed: unknown = validation;
  if (typeof validation === "string") {
    try {
      parsed = JSON.parse(validation);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const raw = (parsed as { options?: unknown }).options;
  if (!Array.isArray(raw)) return [];
  const options: { label: string; value: string | number }[] = [];
  for (const item of raw) {
    const option = readCmsSelectOption(item);
    if (option) options.push(option);
  }
  return options;
}

function editorEntryRefs(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 100) throw new CmsValidationError("Invalid entries");
  const seen = new Set<string>();
  const items: { moduleKey?: string; id: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new CmsValidationError("Invalid entries");
    const record = item as Record<string, unknown>;
    const reference = typeof record.reference === "string" ? record.reference.trim() : "";
    const id = uuid(record.id, "id");
    const moduleKey = reference ? moduleKeyFromReference(reference) : undefined;
    const key = `${moduleKey ?? ""}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(moduleKey ? { moduleKey, id } : { id });
  }
  return items;
}

function moduleKeyFromReference(reference: string) {
  const parsed = parseCmsReference(reference);
  if (parsed?.kind !== "module") throw new CmsValidationError("Invalid reference");
  return parsed.moduleKey;
}

async function editorSummaryImageUrls(database: Database, assetIds: readonly string[], publicStorageBase?: string) {
  const urls = new Map<string, string>();
  const unique = [...new Set(assetIds)];
  for (let offset = 0; offset < unique.length; offset += 80) {
    const chunk = unique.slice(offset, offset + 80);
    if (!chunk.length) continue;
    const db = orm(database);
    const rows = await db
      .table("cms_asset_resource_extensions")
      .as("e")
      .selectRaw("e.id, e.resource_id, e.content_type, s.provider_key")
      .joinRaw("join cms_asset_sources s on s.id=e.source_id")
      .whereRaw(`e.id in (${chunk.map(() => "?").join(",")})`)
      .statement(...chunk)
      .all<{ id: string; resource_id: string; content_type: string | null; provider_key: string }>();
    const storageIds = rows.results.flatMap((row) => assetProviderUsesStorageCatalog(row.provider_key) ? [row.resource_id] : []);
    const files = new Map((await listStorageEntriesByIds(database, storageIds)).map((file) => [file.id, file]));
    for (const row of rows.results) {
      const file = files.get(row.resource_id);
      const url = editorDeliveryUrl({
        providerKey: row.provider_key,
        resourceId: row.resource_id,
        contentType: row.content_type,
        visibility: file?.visibility,
        storageKey: file?.storageKey,
        deliveryPath: file?.deliveryPath,
        publicStorageBase,
      });
      if (url) urls.set(row.id, url);
    }
  }
  return urls;
}

function entitySummary(definitions: readonly ModelField[], values: Readonly<Record<string, unknown>>) {
  const available = definitions.filter(field => ownFieldValue(values, field.key) != null);
  const summaryField = (role: CmsSummaryRole) => available.find(field =>
    field.definition.summary === role && cmsFieldType(field.type).summaries?.includes(role));
  const titleField = summaryField("title");
  const imageField = summaryField("image");
  const title = titleField ? summaryText(titleField.type, values[titleField.key]) : "";
  const image = imageField ? summaryImage(values[imageField.key]) : undefined;
  const link = available.flatMap(field => {
    const behavior = cmsValueBehavior(field.type);
    return behavior && cmsEmbedFact(behavior.embed).inline ? [storedSummaryLink(values[field.key])] : [];
  }).find(Boolean);
  return { ...(title ? { title } : {}), ...(image ? { image } : {}), ...(link ? { link } : {}) };
}

function summaryText(type: string, value: unknown) {
  const source = Array.isArray(value) ? value[0] : value;
  return cmsFieldType(type).plainText?.(source)?.replace(/\s+/g, " ").trim() ?? "";
}

function storedSummaryLink(value: unknown) {
  const source = Array.isArray(value) ? value.find((item) => isCmsLinkValue(item)) : value;
  if (!isCmsLinkValue(source)) return undefined;
  if ("href" in source) return { target: source.target, href: source.href };
  return { target: source.target, reference: source.reference, id: source.id };
}

const summaryFieldMatches = {
  title: (field: { displayName: boolean }) => field.displayName,
  image: (field: { type: string }) => entryImageColumn(field.type),
} satisfies Record<CmsSummaryRole, (field: { displayName: boolean; type: string }) => boolean>;

function entryImageColumn(type: string) {
  const behavior = cmsValueBehavior(type);
  return behavior?.resource === "asset" && (behavior.item ?? type) === "image";
}

function summaryImage(value: unknown) {
  const source = Array.isArray(value) ? value[0] : value;
  if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
  const record = source as { reference?: unknown; id?: unknown };
  if (record.reference !== formatAssetReference("image") || typeof record.id !== "string" || !record.id) return undefined;
  return { assetId: record.id };
}

function presentationTitle(fields: Record<string, unknown>, fallback: string) {
  for (const value of Object.values(fields)) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return fallback || "Entry";
}

export async function retargetEntryPageTemplates(database: Database, moduleId: string, fromKeys: readonly string[], toKey: string) {
  if (!fromKeys.length) return;
  const db = orm(database);
  const condition = "module_id=? and template_key in (select value from json_each(?))";
  const keys = JSON.stringify(fromKeys);
  if (!await db.table("cms_pages").selectRaw("1 as present").whereRaw(condition, moduleId, keys).limitRaw("1").statement().first()) return;
  const storage = await readEntryStorage(database, moduleId);
  if (!storage) throw new CmsConflictError("CMS entity table is missing");
  const table = fixedIdentifier(storage.layout.table);
  const now = new Date().toISOString();
  await database.batch([
    entryLayoutGuard(database, moduleId, storage.layout),
    db.table("cms_pages").updateRaw("template_key=template_key").whereRaw(condition).statement(moduleId, keys),
    db.table(fromExpression(table)).updateRaw("revision=revision+1,updated_at=?")
      .whereRaw(`module_id=? and page_id in (select id from cms_pages where ${condition})`)
      .statement(now, moduleId, moduleId, keys),
    db.table("cms_pages").updateRaw("template_key=?,updated_at=?").whereRaw(condition).statement(toKey, now, moduleId, keys),
    db.table("cms_modules").updateRaw("entry_epoch=entry_epoch+1").whereRaw("id=? and changes()>0", moduleId).statement(),
  ]);
}

export async function cmsPageRouteExists(database: Database, siteId: string, routePath: string) {
  const db = orm(database);
  const row = await db
    .table("cms_pages")
    .select("id")
    .where("route_path", routePath)
    .limit(1)
    .first<{ id: string }>();
  return Boolean(row);
}
