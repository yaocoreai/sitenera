import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-assets", {
  title: "CMS assets",
  summary: "Manage asset folders, uploads, and extended assets.",
  instructions: "Identify the asset in the selected site. Distinguish browsing assets from choosing an asset for a form.",
  source: "./agent/llms.md",
  contracts: ["cms-asset"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.assets")
