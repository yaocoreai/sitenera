import { defineAgentGuide, defineAgentModule } from "../../common/agent/documents.ts"
import { defineAgentPage } from "../../common/agent/pages.ts"
import { readSearchPerformanceAgentView } from "../../common/agent/views.ts"

const guide = defineAgentGuide("analytics", {
  title: "Analytics and search performance",
  summary: "Read traffic, search queries, SERP results, and Bing data.",
  source: "./agent/llms.md",
  contracts: ["analytics"],
})

export default defineAgentModule(import.meta.url, [guide])

export const searchPerformanceAgent = defineAgentPage(guide, "analytics.search-performance", {
  readView: readSearchPerformanceAgentView,
  views: { discover: { search: "", instructions: "Use the discovered keyword view for candidate rankings." }, active: { search: "?section=active", instructions: "Use the active keyword view when discussing monitored rankings for the selected site." }, settings: { search: "?view=settings", instructions: "Explain ranking configuration for the selected site. Keep provider credential values private." } },
})

export const overviewAgent = defineAgentPage(guide, "analytics", {
  instructions: "Summarize visitor and session metrics for the selected period. Use the report scope and the availability of unique visitors when interpreting totals.",
})

export const trendsAgent = defineAgentPage(guide, "analytics", {
  instructions: "Compare daily, hourly, weekly, or monthly results using the period and comparison shown by the report.",
})

export const pagesAgent = defineAgentPage(guide, "analytics", {
  instructions: "Distinguish entry-level pageviews, landing pages, and unmatched paths. A row can aggregate multiple languages of one entry.",
})

export const acquisitionAgent = defineAgentPage(guide, "analytics", {
  instructions: "Use channel or referrer dimensions to explain how traffic reached the selected site.",
})

export const audienceAgent = defineAgentPage(guide, "analytics", {
  instructions: "Explain country, language, and device breakdowns using their recorded dimensions and denominators.",
})

export const engagementAgent = defineAgentPage(guide, "analytics", {
  instructions: "Use the Engagement report and its selected range when explaining measures of visitor interaction.",
})

export const actionsAgent = defineAgentPage(guide, "analytics", {
  instructions: "Differentiate clicks, outbound links, downloads, video plays, copies, and shares before reporting counts.",
})

export const searchAgent = defineAgentPage(guide, "analytics", {
  instructions: "Use recorded on-site queries, empty results, and result clicks for questions about internal search.",
})

export const featuresAgent = defineAgentPage(guide, "analytics", {
  instructions: "Interpret feature markers and recorded outcomes according to their instrumentation definitions.",
})

export const goalsAgent = defineAgentPage(guide, "analytics", {
  instructions: "Explain counted form submissions and instrumented conversion actions using their recorded names.",
})

export const retentionAgent = defineAgentPage(guide, "analytics", {
  instructions: "Use the report's selected period and retention definitions when interpreting returning activity.",
})

export const experienceAgent = defineAgentPage(guide, "analytics", {
  instructions: "Identify the performance or error metric and its units before comparing page experience.",
})

export const technologyAgent = defineAgentPage(guide, "analytics", {
  instructions: "Explain technology breakdowns using the requested dimension and time range.",
})
