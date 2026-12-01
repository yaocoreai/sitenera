import { errorTemplateKey } from "../contract/error-template.ts";
import { requirePublicEntryModuleId } from "../entry/public-modules.ts";
import { publicEntrySource } from "../entry/public-source.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { s, type AnySchema } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { assertOpenCmsModule } from "../module/service.ts";
import { createCmsEntryService } from "../entry/service.ts";
import { cmsFound, cmsPageInput, cmsPageResult, cmsPublicModuleKeyInput, cmsStatus, cmsToolHost, cmsToolResult } from "./runtime.ts";

export const cmsEntryListTool = defineAITool({
  key: "cms.entry.list",
  description: "List entry metadata in a known moduleId, optionally narrowing by status or parentEntryId. Returns paginated items with IDs, display labels and page metadata where available. Use the entry query for keyword search or field values.",
  input: s.object({
    moduleId: s.string().uuid(),
    ...cmsPageInput(),
    status: cmsStatus.optional(),
    parentEntryId: s.string().uuid().optional(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const query = input as {
        moduleId: string;
        page: number;
        pageSize: number;
        status?: string;
        parentEntryId?: string;
      };
      const entries = createCmsEntryService(await host.database());
      const page = await entries.list(query.moduleId, {
        offset: (query.page - 1) * query.pageSize,
        limit: query.pageSize,
        status: query.status,
        parentEntryId: query.parentEntryId,
      });
      return cmsPageResult(page, query);
    };
  },
});

export const cmsEntryGetTool = defineAITool({
  key: "cms.entry.get",
  description: "Read metadata for one known entryId, including its moduleId and optional page. For its content, query that module with an id equality filter.",
  input: s.object({
    entryId: s.string().uuid(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const { entryId } = input as { entryId: string };
      const entries = createCmsEntryService(await host.database());
      return cmsToolResult(cmsFound(await entries.get(entryId), "CMS entry not found"));
    };
  },
});

type EntryModuleInput = { moduleId?: string; moduleKey?: string };

function entryToolInput<T extends Readonly<Record<string, AnySchema>>>(open: boolean, fields: T) {
  const moduleId = s.string().uuid().describe("CMS module UUID, when already known.");
  return open
    ? s.object({ ...fields, moduleId: moduleId.optional(), moduleKey: cmsPublicModuleKeyInput().optional() }).check(hasOneEntryModule)
    : s.object({ ...fields, moduleId });
}

function hasOneEntryModule(input: EntryModuleInput) {
  return Boolean(input.moduleId) !== Boolean(input.moduleKey);
}

function resolveEntryModuleId(database: Database, input: EntryModuleInput) {
  return input.moduleKey ? requirePublicEntryModuleId(database, input.moduleKey) : cmsFound(input.moduleId, "CMS module not found");
}

function cmsEntrySchemaToolFor(access: "full" | "public") {
  const open = access === "public";
  return defineAITool({
    key: open ? "cms.entry.schema.public" : "cms.entry.schema",
    description: open
      ? "Inspect active public fields in one CMS module. Supply its exact public moduleKey (for example product) or its known moduleId. Use the returned field keys, types and filter operators for structured queries."
      : "Inspect active field definitions for a known moduleId, including private models. Use the returned fields and filters to choose valid keys and operators for a structured query.",
    input: entryToolInput(open, {}),
    create(app) {
      const host = cmsToolHost(app);
      return async (input) => {
        const module = input as EntryModuleInput;
        const database = await host.database();
        const moduleId = await resolveEntryModuleId(database, module);
        if (open && !module.moduleKey) await assertOpenCmsModule(database, moduleId);
        const entries = createCmsEntryService(database);
        return cmsToolResult(await entries.schema(moduleId, open ? { openOnly: true } : undefined));
      };
    },
  });
}

export const cmsEntrySchemaTool = cmsEntrySchemaToolFor("full");
export const cmsEntrySchemaPublicTool = cmsEntrySchemaToolFor("public");

function entryQueryInput(open: boolean) {
  return entryToolInput(open, {
    locale: s.string().trim().min(1).max(35).optional(),
    keyword: s.string().trim().min(1).max(200).optional(),
    filters: s.array(s.object({
      field: s.string().trim().min(1).max(128),
      operator: s.string().trim().min(1).max(32),
      value: s.json().optional(),
    })).max(10).optional(),
    sort: s.object({
      field: s.string().trim().min(1).max(128),
      direction: s.enum(["asc", "desc"] as const).optional(),
    }).optional(),
    requireActive: s.boolean().optional(),
    ...cmsPageInput(),
  });
}

function cmsEntryQueryToolFor(access: "full" | "public") {
  const open = access === "public";
  return defineAITool({
    key: open ? "cms.entry.query.public" : "cms.entry.query",
    description: open
      ? "Search public fields in one CMS module. Supply its exact public moduleKey (for example product for product details) or its known moduleId. Set requireActive to true for visitor results. Supply locale for localized fields; the default is the site's source locale. Use keyword for a topic or filters for structured queries, including id eq for a known entry. Results include public fields and published page sources. Use total and pageSize to paginate."
      : "Read entry fields in a known moduleId, including private models. Use keyword for text search, locale for translated values and requireActive to restrict status. For an exact entry use filters with field id, operator eq and value equal to its ID. Inspect the module schema for custom filters and sorting. Read items and total before requesting another page. For visitor searches use the public query.",
    input: entryQueryInput(open),
    create(app) {
      const host = cmsToolHost(app);
      return async (input, context) => {
        const query = input as EntryModuleInput & { keyword?: string; locale?: string };
        const [database, translation] = await Promise.all([host.database(), host.translation()]);
        const entries = createCmsEntryService(database, { translation });
        const moduleId = await resolveEntryModuleId(database, query);
        const search = open && context.context?.contentSearchLocale === "source" && query.keyword
          ? { ...query, locale: undefined }
          : query;
        const result = await entries.query(moduleId, search, open ? { publicAccess: true } : undefined);
        if (!open) return cmsToolResult(result);
        return cmsToolResult({
          ...result,
          items: result.items.map(item => ({
            ...item,
            source: item.status === "active" && item.page?.status === "active" && item.page.templateKey !== errorTemplateKey
              ? publicEntrySource(item.presentation.title, item.page.fullPath)
              : null,
          })),
        });
      };
    },
  });
}

export const cmsEntryQueryTool = cmsEntryQueryToolFor("full");
export const cmsEntryQueryPublicTool = cmsEntryQueryToolFor("public");
