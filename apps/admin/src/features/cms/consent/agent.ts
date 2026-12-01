import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"

export const guide = defineAgentGuide("cms-consent", {
  title: "Visitor consent",
  summary: "Configure policy references, consent expiry, and the renewal version.",
  source: "./agent/llms.md",
  contracts: ["cms-consent"],
})

export default defineAgentModule(import.meta.url, [guide])
