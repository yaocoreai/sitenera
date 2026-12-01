import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-files", {
  title: "Site files",
  summary: "Find and maintain files at site or domain scope.",
  instructions: "Identify the selected site and file path. Verify the revision before describing a change to published content.",
  source: "./agent/llms.md",
  contracts: ["cms-file"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.files")
