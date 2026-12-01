import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cache", {
  title: "Service cache",
  summary: "Find, read, and clear cache entries in the current Service.",
  instructions: "Identify the active cache scope before explaining invalidation and verify the affected key or namespace.",
  source: "./agent/llms.md",
  contracts: ["cache"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cache")
