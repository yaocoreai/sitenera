import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { adminIconUrl } from "@admin/api/http/admin-icon"
import { applyStoredAdminFontSize } from "@admin/common/app/font-size"
import { applyStoredLocale } from "@admin/common/i18n"
import { startTranslationSync } from "@admin/app/translation-sync"
import { AppProvider } from "@admin/app/providers"
import { AdminEntry } from "@admin/app/entry"
import "@admin/app/styles/index.css"
import { msg } from "@admin/common/i18n";

applySiteIcon()

const root = document.getElementById("root")

if (!root) {
  throw new Error(msg("Operations console root node is missing."))
}

const rootNode = root

function start() {
  applyStoredAdminFontSize()
  applyStoredLocale()
  startTranslationSync()
  createRoot(rootNode).render(
    <StrictMode>
      <AppProvider>
        <AdminEntry />
      </AppProvider>
    </StrictMode>,
  )
}

start()

function applySiteIcon() {
  const href = adminIconUrl()
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = document.createElement("link")
    link.rel = "icon"
    document.head.append(link)
  }
  link.removeAttribute("type")
  link.href = href
}
