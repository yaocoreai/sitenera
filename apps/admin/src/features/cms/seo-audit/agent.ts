import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"

export const guide = defineAgentGuide("cms-seo-audit", {
  title: "SEO audits",
  summary: "Start site audits, read audit results, and inspect a single page.",
  instructions: "Inspect the mounted audit report before explaining score, progress, or rule counts. Keep the site audit separate from a scoped page or module inspection. Report review-only findings separately, and verify the run state before treating counts as final.",
  source: "./agent/llms.md",
  contracts: ["cms-seo-audit"],
})

export default defineAgentModule(import.meta.url, [guide])
