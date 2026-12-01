import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { createCmsModuleService } from "../module/service.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { cmsFound, cmsPageInput, cmsPageResult, cmsStatus, cmsToolHost, cmsToolResult } from "./runtime.ts";

function moduleListInput() {
  return s.object({
    ...cmsPageInput(),
    keyword: s.string().trim().min(1).max(128).optional(),
    status: cmsStatus.optional(),
  });
}

function cmsModuleListToolFor(access: "full" | "public") {
  const open = access === "public";
  return defineAITool({
    key: open ? "cms.module.list.public" : "cms.module.list",
    description: open
      ? "Discover public CMS modules when the relevant key is unknown. Use status active for visitor searches. Keyword matches module names and keys. Use a returned key as moduleKey for public search, schema or query, or a returned ID as moduleId for public schema or query."
      : "Discover CMS modules, including private models, by name, key or status. Omit keyword to browse all types. Use the returned id for schema and entry operations. For visitor discovery use the public module list.",
    input: moduleListInput(),
    create(app) {
      const host = cmsToolHost(app);
      return async (input) => {
        const query = input as {
          page: number;
          pageSize: number;
          keyword?: string;
          status?: string;
        };
        const modules = createCmsModuleService(await host.database());
        const page = await modules.list(cmsSiteOwnerId, {
          offset: (query.page - 1) * query.pageSize,
          limit: query.pageSize,
          keyword: query.keyword,
          status: query.status,
          ...(open ? { openOnly: true } : {}),
        });
        return cmsPageResult(page, query);
      };
    },
  });
}

export const cmsModuleListTool = cmsModuleListToolFor("full");
export const cmsModuleListPublicTool = cmsModuleListToolFor("public");

export const cmsModuleGetTool = defineAITool({
  key: "cms.module.get",
  description: "Read metadata for one known moduleId, including a private model. Use a module list to discover an unknown ID or the schema tool to inspect its fields.",
  input: s.object({
    moduleId: s.string().uuid(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const { moduleId } = input as { moduleId: string };
      const modules = createCmsModuleService(await host.database());
      return cmsToolResult(cmsFound(await modules.get(moduleId), "CMS module not found"));
    };
  },
});
