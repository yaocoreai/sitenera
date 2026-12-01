import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { createCmsAssetService } from "../asset/service.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { cmsAssetTypes } from "../value/resource-ref.ts";
import { cmsPageInput, cmsStatus, cmsToolHost, cmsToolResult, type CmsToolHost } from "./runtime.ts";

export const cmsAssetSourcesTool = defineAITool({
  key: "cms.asset.sources",
  description: "Discover configured asset libraries when the source is unknown. Optionally filter by status. Use the returned source id and directory driver to browse that library.",
  input: s.object({
    status: cmsStatus.optional(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const query = input as { status?: string };
      const assets = await assetService(host);
      return cmsToolResult({ items: await assets.listSources(cmsSiteOwnerId, query.status) });
    };
  },
});

export const cmsAssetBrowseTool = defineAITool({
  key: "cms.asset.browse",
  description: "Find assets within a known sourceId. Use directory for a storage path or directoryId for a virtual folder. Use includeSubfolders for descendants. Keyword matches storage paths or virtual directory names and asset metadata. Narrow by type or status and page through items using total.",
  input: s.object({
    sourceId: s.string().uuid(),
    directoryId: s.string().uuid().optional(),
    directory: s.string().max(2048).optional(),
    keyword: s.string().max(255).optional(),
    includeSubfolders: s.boolean().optional(),
    type: s.enum(cmsAssetTypes).optional(),
    status: cmsStatus.optional(),
    ...cmsPageInput(200, 50),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const query = input as { sourceId: string };
      const assets = await assetService(host);
      return cmsToolResult(await assets.browse(query.sourceId, query));
    };
  },
});

export const cmsAssetGetTool = defineAITool({
  key: "cms.asset.get",
  description: "Resolve a known asset reference by its extensionId. For an asset.file field, pass the reference id. Read delivery.type and the returned URL to distinguish a downloadable file from other media. If delivery is absent, no delivery link is established.",
  input: s.object({
    extensionId: s.string().uuid(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const { extensionId } = input as { extensionId: string };
      const assets = await assetService(host);
      return cmsToolResult(await assets.readExtension(extensionId));
    };
  },
});

async function assetService(host: CmsToolHost) {
  const [database, storage, cache] = await Promise.all([
    host.database(),
    host.storage(),
    host.cache(),
  ]);
  return createCmsAssetService(database, storage, cache);
}
