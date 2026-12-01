import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readSiteAgentView } from "../../../common/agent/views.ts"
import { guide as consent } from "../consent/agent.ts"
import { guide as manifest } from "../manifests/agent.ts"

const guide = defineAgentGuide("cms-site", {
  title: "Site settings",
  summary: "Find the current site, its languages, public status, and fixed fields.",
  source: "./agent/llms.md",
  contracts: ["cms-site", "cms-field"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "cms.site", {
  readView: readSiteAgentView,
  views: {
    audit: { search: "", instructions: "Review the selected site's readiness and public status before diagnosing publication." },
    basic: { search: "?view=settings", instructions: "Verify the selected site before explaining configuration changes." },
    fields: { search: "?view=fields", instructions: "Identify the site field and the locale scope before explaining a change." },
    manifest: { search: "?view=manifest", feature: "cms.manifest", guideSlug: manifest.slug, instructions: manifest.instructions ?? manifest.summary },
    consent: { search: "?view=consent", feature: "cms.consent", guideSlug: consent.slug, instructions: consent.instructions ?? consent.summary },
  },
})
