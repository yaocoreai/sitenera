import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("guest", {
  title: "Guest accounts and sessions",
  summary: "Review guest activity and revoke specific accounts or sessions.",
  source: "./agent/llms.md",
  contracts: ["guest"],
})

export default defineAgentModule(import.meta.url, [guide])

export const activityAgent = defineAgentPage(guide, "guest", {
  instructions: "Explain guest creations, last-seen activity, and revoked sessions for the selected period.",
})

export const accountsAgent = defineAgentPage(guide, "guest", {
  instructions: "Identify the guest account first. Revoking its sessions signs the guest out while retaining the account record.",
})

export const sessionsAgent = defineAgentPage(guide, "guest", {
  instructions: "Distinguish the selected device session from the guest account and its other sessions.",
})
