import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("member", {
  title: "Member accounts and sessions",
  summary: "Find members, activity, and sessions, and update account status.",
  source: "./agent/llms.md",
  contracts: ["member"],
})

export default defineAgentModule(import.meta.url, [guide])

export const activityAgent = defineAgentPage(guide, "member", {
  instructions: "Interpret account and session creation, last-seen activity, and revocations within the selected time range.",
})

export const accountsAgent = defineAgentPage(guide, "member", {
  instructions: "Identify the member account and its current status before explaining an account-level change.",
})

export const sessionsAgent = defineAgentPage(guide, "member", {
  instructions: "Use the device session and its owning member to scope revocation. Revocation signs that device out.",
})
