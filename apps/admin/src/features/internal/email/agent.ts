import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readEmailAgentView } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("email", {
  title: "Email configuration",
  summary: "Configure service mailboxes and verify mail delivery.",
  source: "./agent/llms.md",
  contracts: ["email"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "email", {
  readView: readEmailAgentView,
  views: { overview: { search: "", instructions: "Identify the configured sending mailbox before explaining mail delivery." }, account: { search: "?view=account", instructions: "Check the active mailbox settings. Keep credentials private and treat a test email as a separate operation." } },
})
