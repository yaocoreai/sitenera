import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../../../common/ai/contracts.ts";
import { publicEntrySearchTermLimit, searchPublicEntries } from "../entry/public-search.ts";
import { cmsPublicModuleKeyInput, cmsToolHost, cmsToolResult } from "./runtime.ts";

export const cmsEntrySearchPublicTool = defineAITool({
  key: "cms.entry.search.public",
  description: "Find public site entries. Set moduleKey to restrict results to the exact public CMS module for the requested resource type. Omit it for a site-wide search. Supply one to four short source-language terms, most specific first. Preserve model codes. Set primaryTopicOnly to rank matches for the first term ahead of alternate terms. Use focus phrases to locate evidence for factual questions. Results include entry IDs, excerpts and published page sources. Set includeFiles to retrieve verified file references.",
  input: s.object({
    terms: s.array(s.string().trim().min(1).max(100)).min(1).max(publicEntrySearchTermLimit),
    focus: s.array(s.string().trim().min(1).max(80)).min(1).max(publicEntrySearchTermLimit).optional(),
    primaryTopicOnly: s.boolean().optional(),
    moduleKey: cmsPublicModuleKeyInput().optional(),
    includeFiles: s.boolean().optional(),
  }),
  create(app) {
    const host = cmsToolHost(app);
    return async input => {
      const [database, config] = await Promise.all([host.database(), host.config()]);
      return cmsToolResult(await searchPublicEntries({ database, config, publicStorageBase: host.configuration?.publicStorageBase },
        input as Parameters<typeof searchPublicEntries>[1]));
    };
  },
});
