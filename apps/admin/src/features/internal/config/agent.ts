import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("config", {
  title: "Service configuration",
  summary: "Read, update, and delete Service configuration by key.",
  instructions: "Identify the configuration key and its scope. Keep secret values private.",
  source: "./agent/llms.md",
  contracts: ["config", "public/config"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "config")
