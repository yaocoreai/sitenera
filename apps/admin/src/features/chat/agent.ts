import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("chat", {
  title: "Visitor chat and support",
  summary: "Configure support, review conversations, and process visitor submissions.",
  source: "./agent/llms.md",
  contracts: ["chat"],
})

export default defineAgentModule(import.meta.url, [guide])

export const settingsAgent = defineAgentPage(guide, "chat", {
  instructions: "Explain settings for the selected site's visitor chat. Inspect the mounted settings form to identify its current sections.",
})

export const activityAgent = defineAgentPage(guide, "chat", {
  instructions: "Interpret opens, conversations, cards, searches, and submissions using the selected site and date range.",
})

export const messagesAgent = defineAgentPage(guide, "chat", {
  instructions: "Distinguish visitor-facing messages from knowledge corpus records before explaining edits or removal.",
})

export const conversationsAgent = defineAgentPage(guide, "chat", {
  instructions: "Verify the selected site and conversation. Distinguish moderation and deletion from reading a transcript.",
})

export const submissionsAgent = defineAgentPage(guide, "chat", {
  instructions: "Identify the selected submission and distinguish its moderation mark from the original response.",
})
