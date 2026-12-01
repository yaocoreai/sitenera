import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"

export const guide = defineAgentGuide("cms-manifests", {
  title: "Web Manifest",
  summary: "Read or create the current site's manifest and verify its public response.",
  source: "./agent/llms.md",
  contracts: ["cms-manifest"],
})

export default defineAgentModule(import.meta.url, [guide])
