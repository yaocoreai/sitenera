import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"

export const guide = defineAgentGuide("cms-merchant", {
  title: "Merchant product feeds",
  summary: "Maintain product feed mappings and verify exports.",
  source: "./agent/llms.md",
  contracts: ["cms-merchant"],
})

export default defineAgentModule(import.meta.url, [guide])
