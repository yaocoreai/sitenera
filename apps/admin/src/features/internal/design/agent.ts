import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"

const guide = defineAgentGuide("design", {
  title: "Admin component demos",
  summary: "Find form, list, and slider examples and their related guides.",
  source: "./agent/llms.md",
  contracts: [],
})

export default defineAgentModule(import.meta.url, [guide])

export const formAgent = defineAgentPage(guide, "design", {
  instructions: "Use this demo to inspect AppForm controls and layout. Treat all data in this demo as sample data.",
})

export const cmsFormAgent = defineAgentPage(guide, "design", {
  instructions: "Use this demo to explain CMS form fields and the visible controls provided by the CMS registry.",
})

export const tableAgent = defineAgentPage(guide, "design", {
  instructions: "Use the mounted table tools to demonstrate supported table selection and sorting with sample rows.",
})

export const dataAgent = defineAgentPage(guide, "design", {
  instructions: "Use the mounted Data tools to demonstrate filter, selection, and pagination behavior supported by the sample.",
})

export const sliderChallengeAgent = defineAgentPage(guide, "design", {
  instructions: "Explain the interactive slider demo and leave completing the challenge to the user.",
})
