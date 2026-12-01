import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("cms-warm", {
  title: "Public page warm-up",
  summary: "Find published page versions, warm them by language, and clear their public document cache.",
  instructions: "Confirm the site and the requested page or language before starting warm-up or clearing cache. Report the HTML response status, elapsed time, and cache status when available.",
  source: "./agent/llms.md",
  contracts: ["cms-seo-audit"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.warm")
