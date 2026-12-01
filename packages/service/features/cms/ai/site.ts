import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { createCmsSiteService } from "../site/service.ts";
import { cmsFound, cmsToolHost, cmsToolResult } from "./runtime.ts";

export const cmsSiteGetTool = defineAITool({
  key: "cms.site.get",
  description: "Read site configuration when you need the source language (defaultLocale), supportedLocales, currency or domains. Use localeRouting and domain settings to determine whether language is selected by path or host. Takes no arguments.",
  input: s.object({}),
  create(app) {
    const host = cmsToolHost(app);
    return async () => {
      const sites = createCmsSiteService(await host.database());
      return cmsToolResult(cmsFound(await sites.get(), "CMS site not found"));
    };
  },
});
