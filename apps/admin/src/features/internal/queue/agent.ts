import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { queueTabs } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("queue", {
  title: "Background queues",
  summary: "Review jobs and execution results, and cancel or replay jobs.",
  source: "./agent/llms.md",
  contracts: ["queue"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "queue", {
  ...queueTabs,
  views: {
    overview: { ...queueTabs.views.overview, instructions: "Identify the job, queue, and current status before explaining cancellation or replay." },
    executions: { ...queueTabs.views.executions, instructions: "Use the mounted queue executions report to verify all matching counts and the active filters. Use a specific execution record and its result when diagnosing an attempt. Open the visible row details and inspect the panel." },
  },
})
