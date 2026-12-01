export function readSiteAgentView(search: URLSearchParams) {
  const view = search.get("view")
  switch (view) {
    case "manifest":
    case "consent":
    case "fields":
    case "basic":
      return view
    case "settings":
      return "basic"
    default:
      return "audit"
  }
}

export function readSeoAgentView(search: URLSearchParams) {
  if (search.get("view") !== "settings") return "audit"
  const section = search.get("section")
  return section === "merchant" || section === "robots" || section === "pagination" ? section : "basic"
}

function overviewTabs<View extends string>(detail: View) {
  return {
    views: { overview: { search: "" }, [detail]: { search: `?view=${detail}` } },
    readView: (search: URLSearchParams): "overview" | View => search.get("view") === detail ? detail : "overview",
  }
}

export const storageTabs = overviewTabs("files")
export const queueTabs = overviewTabs("executions")
export const scheduleTabs = overviewTabs("runs")
export const eventTabs = overviewTabs("deliveries")

export const readStorageAgentView = storageTabs.readView
export const readQueueAgentView = queueTabs.readView
export const readScheduleAgentView = scheduleTabs.readView
export const readEventAgentView = eventTabs.readView

export function readEmailAgentView(search: URLSearchParams) {
  const view = search.get("view")
  return view === "account" || view === "test" ? "account" : "overview"
}

export function readSearchPerformanceAgentView(search: URLSearchParams) {
  if (search.get("view") === "settings") return "settings"
  return search.get("section") === "active" ? "active" : "discover"
}

export function readCredentialsAgentView(search: URLSearchParams) {
  return search.get("tab") === "ops" ? "ops" : "agent"
}

export function readPaymentOverviewAgentView(search: URLSearchParams) {
  return search.get("mode") === "test" ? "test" : "live"
}

export function readCmsSyncAgentView(search: URLSearchParams) {
  return search.get("mode") === "replace" ? "replace" : "add"
}
