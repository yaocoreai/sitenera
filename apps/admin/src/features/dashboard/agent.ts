import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("dashboard", {
  title: "Dashboard",
  summary: "Review site content counts and visitor traffic.",
  instructions: "Use dashboard counts as an overview of the selected site. Open the relevant feature guide for record-level details.",
  source: "./agent/llms.md",
  contracts: [],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "dashboard")
