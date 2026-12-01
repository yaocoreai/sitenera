import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-injections", {
  title: "Site injections",
  summary: "Maintain site-level and domain-level HTML injections.",
  instructions: "Identify the site and injection record. Check its scope, placement, and status before explaining an edit.",
  source: "./agent/llms.md",
  contracts: ["cms-injection"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.injections")
