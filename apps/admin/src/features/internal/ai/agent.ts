import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("ai", {
  title: "AI providers and tools",
  summary: "Configure and test providers, built-in agents, and tools.",
  instructions: "Distinguish provider, model, agent, and tool settings. Keep provider credentials private.",
  source: "./agent/llms.md",
  contracts: ["ai", "admin-assistant"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "ai")
