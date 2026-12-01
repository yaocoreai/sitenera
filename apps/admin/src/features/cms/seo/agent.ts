import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readSeoAgentView } from "../../../common/agent/views.ts"
import { guide as audit } from "../seo-audit/agent.ts"
import { guide as merchant } from "../merchant/agent.ts"

const guide = defineAgentGuide("cms-seo", {
  title: "SEO",
  summary: "Manage site SEO templates, page indexing, and localized SEO.",
  source: "./agent/llms.md",
  contracts: ["cms-seo"],
})

export default defineAgentModule(import.meta.url, [guide])

const settings = { feature: "cms.seo", guideSlug: guide.slug }

export const pageAgent = defineAgentPage(audit, "cms.seo.audit", {
  readView: readSeoAgentView,
  views: {
    audit: { search: "", instructions: "Inspect the current site audit run and review the relevant rule before suggesting a change. Distinguish detected issues from review-only findings and verify whether the run is complete." },
    basic: { search: "?view=settings", ...settings, instructions: "Verify the site and locale when discussing SEO defaults or templates." },
    pagination: { search: "?view=settings&section=pagination", ...settings, instructions: "Use the site pagination settings to explain indexing behavior for paginated pages." },
    robots: { search: "?view=settings&section=robots", ...settings, instructions: "Verify the selected site and effective crawler rules when discussing robots settings." },
    merchant: { search: "?view=settings&section=merchant", feature: "cms.merchant", guideSlug: merchant.slug, instructions: merchant.instructions ?? merchant.summary },
  },
})
