import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-domains", {
  title: "Domains and IndexNow",
  summary: "Configure public domains, languages, redirects, and domain verification files.",
  instructions: "Confirm the site and exact hostname before describing domain binding or recovery. Verify DNS and publication status separately.",
  source: "./agent/llms.md",
  contracts: ["cms-domain"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.domains")
