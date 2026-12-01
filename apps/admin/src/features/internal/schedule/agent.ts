import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { scheduleTabs } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("schedule", {
  title: "Scheduled tasks",
  summary: "Inspect schedules, edit timing, and trigger or replay runs.",
  source: "./agent/llms.md",
  contracts: ["schedule"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "schedule", {
  ...scheduleTabs,
  views: {
    overview: { ...scheduleTabs.views.overview, instructions: "Check the schedule and time zone before explaining timing or triggering a task." },
    runs: { ...scheduleTabs.views.runs, instructions: "Use the mounted runs report to verify matching counts and active filters. Verify the specific run and its status before discussing replay. Inspect the detail panel for the visible record." },
  },
})
