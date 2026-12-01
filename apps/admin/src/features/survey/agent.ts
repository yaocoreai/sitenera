import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"

const guide = defineAgentGuide("survey", {
  title: "Surveys and responses",
  summary: "Publish surveys, review activity, and process responses and attachments.",
  source: "./agent/llms.md",
  contracts: ["survey-definition", "survey-settings", "survey-activity", "survey-respondent", "survey-submission", "survey-submission-file-url"],
})

export default defineAgentModule(import.meta.url, [guide])

export const activityAgent = defineAgentPage(guide, "survey", {
  instructions: "Use the selected dates when explaining submission totals and breakdowns by definition, moderation mark, page, or language.",
})

export const definitionsAgent = defineAgentPage(guide, "survey", {
  instructions: "Distinguish definitions from responses and site settings. In the editor, saving from any tab submits the entire survey draft. Check the operation result before reporting success.",
  loadContext: () => import("./agent/definitions.ts").then((module) => module.agent),
})

export const settingsAgent = defineAgentPage(guide, "survey", {
  instructions: "Scope settings guidance to the selected site and inspect the current form sections when available.",
})

export const respondentsAgent = defineAgentPage(guide, "survey", {
  instructions: "Identify the respondent and survey scope before relating an account to its submissions.",
})

export const submissionsAgent = defineAgentPage(guide, "survey", {
  instructions: "Check the survey and respondent filters. Keep answer content, moderation remarks, and attachments distinct.",
})
