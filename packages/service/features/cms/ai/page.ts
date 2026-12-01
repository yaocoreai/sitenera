import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { createPublicPageService } from "../page/service.ts";
import { cmsToolHost, cmsToolResult } from "./runtime.ts";

export const cmsPageGetTool = defineAITool({
  key: "cms.page.get",
  description: "Resolve a known public request using its host and path, optionally origin and search. Use the returned kind: a page contains published fields, lists, refs and SEO. A redirect, file or error is a distinct outcome. For discovery by topic, query entries first and use their returned paths.",
  input: s.object({
    host: s.string().trim().min(1).max(255),
    path: s.string().trim().min(1).max(512),
    origin: s.string().trim().min(1).max(2048).optional(),
    search: s.string().max(2048).optional(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async (input) => {
      const query = input as {
        host: string;
        path: string;
        origin?: string;
        search?: string;
      };
      const [database, cache, translation] = await Promise.all([
        host.database(),
        host.cache(),
        host.translation(),
      ]);
      const themeApp = app as typeof host & {
        configuration: { publicStorageBase?: string };
      };
      const pages = createPublicPageService(database, cache, translation, {
        mode: host.platform.mode,
        ...(themeApp.configuration.publicStorageBase ? { publicStorageBase: themeApp.configuration.publicStorageBase } : {}),
      });
      return cmsToolResult(await pages.get(query));
    };
  },
});
