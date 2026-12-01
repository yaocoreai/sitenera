import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { eventTabs } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("event", {
  title: "Event delivery",
  summary: "Review events, subscriptions, deliveries, and replay results.",
  source: "./agent/llms.md",
  contracts: ["event"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "event", {
  ...eventTabs,
  views: {
    overview: { ...eventTabs.views.overview, instructions: "Distinguish event definitions and subscriptions when explaining delivery behavior." },
    deliveries: { ...eventTabs.views.deliveries, instructions: "Use the mounted deliveries report for counts across the active filters. Identify the specific delivery and its result before discussing replay. Inspect the detail panel for the visible record." },
  },
})
