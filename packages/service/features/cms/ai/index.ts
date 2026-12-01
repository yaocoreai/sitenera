import { defineAIModule } from "../../../common/ai/service.ts";
import { cmsAssetBrowseTool, cmsAssetGetTool, cmsAssetSourcesTool } from "./asset.ts";
import { cmsEntryGetTool, cmsEntryListTool, cmsEntryQueryPublicTool, cmsEntryQueryTool, cmsEntrySchemaPublicTool, cmsEntrySchemaTool } from "./entry.ts";
import { cmsModuleGetTool, cmsModuleListPublicTool, cmsModuleListTool } from "./module.ts";
import { cmsPageGetTool } from "./page.ts";
import { cmsEntrySearchPublicTool } from "./search.ts";
import { cmsSiteGetTool } from "./site.ts";

export const cmsAIToolKeys = [
  "cms.site.get",
  "cms.module.list",
  "cms.module.list.public",
  "cms.module.get",
  "cms.entry.list",
  "cms.entry.get",
  "cms.entry.schema",
  "cms.entry.schema.public",
  "cms.entry.query",
  "cms.entry.query.public",
  "cms.entry.search.public",
  "cms.page.get",
  "cms.asset.sources",
  "cms.asset.browse",
  "cms.asset.get",
] as const;

export const cmsAITools = defineAIModule("cms", cmsAIToolKeys, async () => ({
  tools: [
    cmsSiteGetTool,
    cmsModuleListTool,
    cmsModuleListPublicTool,
    cmsModuleGetTool,
    cmsEntryListTool,
    cmsEntryGetTool,
    cmsEntrySchemaTool,
    cmsEntrySchemaPublicTool,
    cmsEntryQueryTool,
    cmsEntryQueryPublicTool,
    cmsEntrySearchPublicTool,
    cmsPageGetTool,
    cmsAssetSourcesTool,
    cmsAssetBrowseTool,
    cmsAssetGetTool,
  ],
}));

export { projectRichTranslation } from "../field/rich-translation.ts";
