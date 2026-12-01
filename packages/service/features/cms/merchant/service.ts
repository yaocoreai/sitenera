import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { canonicalPolicyPublishes } from "@service/features/cms/contract/canonical-policy.ts";
import { cmsModuleKindHasPages } from "@service/features/cms/contract/module-kind.ts";
import { merchantXml } from "@service/features/cms/contract/merchant-xml.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isStaleConfigError } from "../../../common/config/service.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { readDomainsRecord, readSiteRecord, cmsConfigFrom, cmsSiteOwnerId, merchantConfigKey } from "../site/document.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, uuid } from "../shared.ts";
import { merchantFeedHost, merchantLocaleAllowed, readMerchantFeed } from "./feed.ts";
import { parseMerchantTemplate } from "./template.ts";

export function createCmsMerchantService(database: Database, config = cmsConfigFrom(database)) {
  return {
    async list() {
      const db = orm(database);
      const rows = await db
        .table("cms_modules")
        .select("id", "key", "name")
        .orderBy("sort_order")
        .orderBy("key")
        .getResult<{ id: string; key: string; name: string }>();
      const templates = await config.getMany(rows.results.map(row => merchantConfigKey(row.id)));
      return rows.results.flatMap((row, index) => templates[index] ? [{
        moduleId: row.id, moduleKey: row.key, moduleName: row.name, path: `/merchant-${row.key}.xml`,
      }] : []);
    },
    async read(moduleIdInput: string) {
      const moduleId = uuid(moduleIdInput, "moduleId");
      const db = orm(database);
      const [module, template] = await Promise.all([
        db
          .table("cms_modules")
          .select("key", "name")
          .where("id", moduleId)
          .first<{ key: string; name: string }>(),
        config.get(merchantConfigKey(moduleId)),
      ]);
      if (!module || !template) return undefined;
      return { moduleId, moduleKey: module.key, moduleName: module.name, path: `/merchant-${module.key}.xml`, content: template.value };
    },
    async save(moduleIdInput: string, contentInput: unknown) {
      const moduleId = uuid(moduleIdInput, "moduleId");
      const content = parseMerchantTemplate(contentInput);
      const db = orm(database);
      const module = await db
        .table("cms_modules")
        .select("id", "key", "type", "status")
        .where("id", moduleId)
        .first<{ id: string; key: string; type: string; status: string }>();
      if (!module || module.status !== "active" || !cmsModuleKindHasPages(module.type)) throw new CmsNotFoundError("CMS module not found");
      const plan = await config.prepareSet(merchantConfigKey(moduleId), { value: content, visibility: "private" });
      // Serialize template creation with deletion of its owning module.
      const lock = db
        .table("cms_modules")
        .where(expr.eq(expr.col("id"), moduleId))
        .update({ revision: expr.col("revision") })
        .statement();
      const guard = db.table().selectRaw("1 * (case when exists (select 1 from cms_modules where id=? and type=? and status='active') then 1 else json_extract('module changed', '$') end) as valid", moduleId, module.type).statement();
      try {
        const results = await database.batch([lock, guard, ...plan.statements]);
        await plan.complete(results.slice(2));
      } catch (error) {
        if (isStaleConfigError(error)) throw new CmsConflictError("Merchant template revision conflict");
        const db = orm(database);
        const eligible = await db
          .table("cms_modules")
          .select("id")
          .where("id", moduleId)
          .where("type", module.type)
          .where("status", "active")
          .first();
        if (!eligible) throw new CmsNotFoundError("CMS module not found");
        throw error;
      }
      return {
        moduleId,
        moduleKey: module.key,
        path: `/merchant-${module.key}.xml`,
        content,
      };
    },
    async delete(moduleIdInput: string) {
      const moduleId = uuid(moduleIdInput, "moduleId");
      if (!await config.delete(merchantConfigKey(moduleId))) throw new CmsNotFoundError("Merchant template not found");
      return { moduleId, deleted: true as const };
    },
    async export(input: Readonly<{ moduleId: string; domainId: string; locale: string }>, translation?: Translation) {
      const moduleId = uuid(input.moduleId, "moduleId");
      const domainId = uuid(input.domainId, "domainId");
      const db = orm(database);
      const [site, domains, module] = await Promise.all([
        readSiteRecord(config),
        readDomainsRecord(config),
        db.table("cms_modules").select("key").where("id", moduleId).first<{ key: string }>(),
      ]);
      const domain = domains.value.items.find((item) => item.id === domainId && canonicalPolicyPublishes(item.canonicalPolicy));
      if (!site || !domain || !module) throw new CmsNotFoundError("Merchant feed not found");
      const host = merchantFeedHost({
        siteId: cmsSiteOwnerId,
        domainLocale: domain.defaultLocale,
        defaultLocale: site.value.defaultLocale,
        defaultCurrency: site.value.defaultCurrency,
        supportedLocales: site.value.supportedLocales,
        localeRouting: site.value.localeRouting,
      });
      const locale = input.locale.trim().toLowerCase();
      if (!merchantLocaleAllowed(host, locale)) throw new CmsValidationError("Invalid locale");
      const document = await readMerchantFeed({
        database,
        config,
        translation,
        host,
        origin: `https://${domain.host}`,
        locale,
        moduleKey: module.key,
      });
      if (!document) throw new CmsNotFoundError("Merchant feed not found");
      return { filename: `merchant-${module.key}.xml`, body: merchantXml(document) };
    },
  };
}
