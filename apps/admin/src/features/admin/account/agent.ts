import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readCredentialsAgentView } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("admin-account", {
  title: "Administrator accounts and credentials",
  summary: "Manage profiles, sessions, Agent tokens, and OPS access.",
  source: "./agent/llms.md",
  contracts: ["admin-profile", "admin-session", "admin-agent"],
})

export default defineAgentModule(import.meta.url, [guide])

export const profileAgent = defineAgentPage(guide, "admin.account", {
  instructions: "Use the currently signed-in administrator as the target for profile guidance.",
})

export const credentialsAgent = defineAgentPage(guide, "admin.account", {
  readView: readCredentialsAgentView,
  views: {
    agent: { search: "", instructions: "Explain Agent token creation, use, and revocation. Never request or reveal token values in the chat." },
    ops: { search: "?tab=ops", instructions: "Explain OPS access for remote operations and its effect on dependent connections. Never request or reveal OPS keys in the chat." },
  },
})
