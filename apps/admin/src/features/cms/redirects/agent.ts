import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-redirects", {
  title: "Path redirects",
  summary: "Find, configure, and verify public-site redirects.",
  instructions: "Verify the site, source path, destination, and redirect status before explaining how a rule affects traffic.",
  source: "./agent/llms.md",
  contracts: ["cms-redirect"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.redirects")
