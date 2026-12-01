import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("translation", {
  title: "Translation and UI text",
  summary: "Review source text, scenes, and locale results, and edit, generate, or retry translations.",
  source: "./agent/llms.md",
  contracts: ["translation"],
})

export default defineAgentModule(import.meta.url, [guide])

export const overviewAgent = defineAgentPage(guide, "translation", {
  instructions: "Read translation statistics by group and distinguish counts of sources from translated results.",
})

export const sourcesAgent = defineAgentPage(guide, "translation", {
  instructions: "Identify the source by scene and key before explaining how its localized results are generated.",
})

export const resultsAgent = defineAgentPage(guide, "translation", {
  instructions: "Verify the source key and target locale before explaining a result, retry, or edit.",
})
