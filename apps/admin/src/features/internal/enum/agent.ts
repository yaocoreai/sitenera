import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("enum", {
  title: "Reference dictionaries",
  summary: "Query and maintain dictionaries and enum entries.",
  instructions: "Identify the enum and item key used by the dependent feature before explaining a change.",
  source: "./agent/llms.md",
  contracts: ["enum", "public/enum"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "enum")
