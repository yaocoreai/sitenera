import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-themes", {
  title: "Themes, templates, and page composition",
  summary: "Edit layouts, templates, and localized pages. Preview and publish themes.",
  instructions: "Confirm the selected site, theme, and current status before explaining installation or activation.",
  source: "./agent/llms.md",
  contracts: ["cms-theme"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.themes")

export const editorAgent = defineAgentPage(guide, "cms.theme.editor", {
  params: ["themeId"],
  instructions: "Inspect the current theme, editor selection and draft state. List available objects before selecting or adding one. Rediscover the active panel and form after a selection change. Edit supported fields through the registered form draft actions. Save or publish in the editor after reviewing the changes.",
  loadContext: () => import("./agent/context.ts").then((module) => module.agent),
})
