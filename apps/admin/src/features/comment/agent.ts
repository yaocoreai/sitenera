import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("comment", {
  title: "Comments and moderation",
  summary: "Manage comment threads, moderation status, and settings.",
  source: "./agent/llms.md",
  contracts: ["comment"],
})

export default defineAgentModule(import.meta.url, [guide])

export const moderationAgent = defineAgentPage(guide, "comment", {
  instructions: "Identify the selected comment or association and its current moderation and visibility state.",
})

export const activityAgent = defineAgentPage(guide, "comment", {
  instructions: "Use the report tools to summarize comments and replies across the current Service for the selected date range. Read the relevant dataset for moderation marks, visibility, author types, or target associations. The page's selected site supplies target links.",
})

export const settingsAgent = defineAgentPage(guide, "comment", {
  instructions: "Scope settings to the selected site and check which fields the mounted form exposes.",
})
