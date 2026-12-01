import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { readPaymentOverviewAgentView } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("payment", {
  title: "Payments and reconciliation",
  summary: "Review payments and reconciliation, retry notifications or publishing, and maintain providers.",
  source: "./agent/llms.md",
  contracts: ["payment"],
})

export default defineAgentModule(import.meta.url, [guide])

const listInstructions = "Inspect the applied filters and load state. Use setFilters to narrow the list when needed, then read the current tool scope. Use readRecord with an ID from the visible table. The list total covers all matches and the table only shows the current page."

const overviewInstructions = "Use the payment status report for current counts and amounts and the payment activity report for the displayed date range. Processing failure totals are Service-wide. Select the matching failure tab, inspect its visible rows, and open an available row by ID. In the panel, distinguish publication from business delivery. For a delivery failure, match the panel's deliveryId to the exact row returned by readDeliveries."

export const overviewAgent = defineAgentPage(guide, "payment", {
  readView: readPaymentOverviewAgentView,
  views: {
    live: { search: "", instructions: `This overview is in live payment mode. ${overviewInstructions}` },
    test: { search: "?mode=test", instructions: `This overview is in test payment mode. Treat its payment statistics as test activity. ${overviewInstructions}` },
  },
})

export const checkoutsAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Open business notifications by a visible checkout ID, then inspect the panel and read deliveries for the selected event. Verify the related charge separately when discussing settlement.`,
})

export const chargesAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Verify the charge identifier and current status before reasoning about settlement or the related refunds.`,
})

export const refundsAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Use the refund record, associated charge, and current refund state when explaining reconciliation.`,
})

export const subscriptionsAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Identify the subscription and its current state before interpreting recurring payment activity.`,
})

export const webhooksAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Use the webhook record to check the provider event ID and processing status. Business publication and delivery have their own notification panel under checkouts and payment processing failures.`,
})

export const operationsAgent = defineAgentPage(guide, "payment", {
  instructions: `${listInstructions} Distinguish an operation record and its result from the underlying payment state.`,
})

export const settingsAgent = defineAgentPage(guide, "payment", {
  instructions: "Identify the payment provider and configuration in scope. Keep credential values out of the conversation.",
})
