import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readCmsSyncAgentView } from "../../../common/agent/views.ts"

const modulesGuide = defineAgentGuide("cms-modules", {
  title: "CMS modules and structure sync",
  summary: "Read module metadata and apply a theme's module structure.",
  source: "./agent/modules.md",
  contracts: ["cms-module", "cms-sync"],
})

const entriesGuide = defineAgentGuide("cms-entries", {
  title: "CMS entries",
  summary: "Query, create, update, copy, reorder, enable, and disable entries.",
  instructions: "Confirm the current module and selected entries before opening an editor or a batch update panel. Treat opening a panel as preparation and report saved changes only after the business operation succeeds.",
  source: "./agent/entries.md",
  contracts: ["cms-entry", "cms-field"],
})

export default defineAgentModule(import.meta.url, [modulesGuide, entriesGuide])

export const modulesAgent = defineAgentPage(modulesGuide, "cms.modules", {
  instructions: "Inspect the selected site’s module configuration and schema. Use the entries page for record operations.",
})

export const entriesAgent = defineAgentPage(entriesGuide, "cms.entries", {
  params: ["moduleId"],
  instructions: "For questions about this page, read live context first. Use the module, selected entry titles and count, and editing entry to identify the target. Use readOperation for the last save and the guide for what entry and page status mean. Discover the active form before editing. Only submit when asked and never repeat an unverified creation.",
  loadContext: () => import("./agent/context.ts").then((module) => module.agent),
})

export const syncAgent = defineAgentPage(modulesGuide, "cms.sync", {
  readView: readCmsSyncAgentView,
  views: {
    add: { search: "", instructions: "This page shows the additive sync started from the Theme page. Verify the target site and source theme before starting a sync." },
    replace: { search: "?mode=replace", instructions: "This page shows the replacement sync started from the Theme page. Replacement removes records absent from the source manifest, including custom template instances in drafts. Verify the affected structure and outcome before repeating the operation." },
  },
})
