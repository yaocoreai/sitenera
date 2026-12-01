import { useEffect, type ComponentType } from "react"
import { createBrowserRouter, Navigate, useSearchParams, useRouteError } from "react-router"

import { agentRouteId, type AdminAgentRoute } from "@admin/common/agent/pages"
import { adminAgentRoutes } from "@admin/config/routes"
import { expectAdminChunkReload } from "@admin/common/app/chunk-recovery"
import { RootRuntimeLayout } from "@admin/app/layouts/runtime-layout"
import ErrorPage from "@admin/app/pages/error-page"
import { msg, useLocale, useT } from "@admin/common/i18n";
import { useTranslationVersion } from "@admin/common/i18n/react"
import { prioritizeTranslationScene } from "@admin/common/i18n/sync"

function chunkReloadStarted() {
  return document.documentElement.dataset.chunkReload === "1"
}

function reloadAdminEntry() {
  const next = new URL(location.href)
  next.searchParams.set("sitenera-admin-chunk-reload", String(Date.now()))
  location.replace(next.href)
}

function localizedRoute(Page: ComponentType<{ locale?: string }>, scene?: string): ComponentType {
  return function LocalizedRoute() {
    const language = useLocale()
    const version = useTranslationVersion()
    useEffect(() => scene ? prioritizeTranslationScene(scene) : undefined, [scene])
    return <Page locale={`${language}:${version}`} />
  }
}

function lazyComponent(load: () => Promise<{ default: ComponentType; adminI18nScene?: string } | undefined>) {
  return async () => {
    try {
      const loaded = await load()
      if (!loaded?.default) {
        if (chunkReloadStarted()) return new Promise<{ Component: ComponentType }>(() => undefined)
        throw new Error(msg("The page script did not load."))
      }
      return { Component: localizedRoute(loaded.default, loaded.adminI18nScene) }
    } catch (error) {
      const next = router.state.navigation.location
      if (chunkReloadStarted() || await expectAdminChunkReload(error, next && router.createHref(next))) {
        return new Promise<{ Component: ComponentType }>(() => undefined)
      }
      throw error
    }
  }
}

function assistantRoute(route: AdminAgentRoute) {
  return {
    id: agentRouteId(route.path),
    path: route.path.slice(1),
    handle: { loadAgent: route.loadAgent, layout: route.layout },
    lazy: lazyComponent(route.loadPage),
  }
}

function SeoAuditRedirect() {
  const [params] = useSearchParams()
  const search = new URLSearchParams(params)
  search.set("view", "audit")
  return <Navigate replace to={{ pathname: "/cms/seo", search: search.toString() }} />
}

function RouterHydrateFallback() {
  const t = useT()
  return (
    <div className="flex min-h-svh items-center justify-center text-sm text-muted-foreground">
      {t("Opening the admin console...")}</div>
  )
}

function RootError() {
  const routeError = useRouteError()
  const error =
    routeError instanceof Error ? routeError : new Error(msg("The page hit an unhandled error."))
  return <ErrorPage error={error} reset={reloadAdminEntry} />
}

export const router = createBrowserRouter([
  {
    Component: RootRuntimeLayout,
    ErrorBoundary: localizedRoute(RootError),
    HydrateFallback: RouterHydrateFallback,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      {
        path: "login",
        lazy: lazyComponent(() => import("@admin/features/admin/login/pages/login-page")),
      },
      {
        path: "install",
        lazy: lazyComponent(() => import("@admin/features/install/pages/install-page")),
      },
      {
        lazy: lazyComponent(() => import("@admin/app/layouts/site-layout")),
        children: [
          {
            lazy: lazyComponent(() => import("@admin/app/layouts/shell-layout").then((mod) => ({ default: mod.ShellLayout }))),
            children: [
              ...adminAgentRoutes.map(assistantRoute),
              { path: "cms/seo-audit", Component: SeoAuditRedirect },
              { path: "cms/merchant", element: <Navigate replace to="/cms/seo?view=settings&section=merchant" /> },
              { path: "cms/manifests", element: <Navigate replace to="/cms/sites?view=manifest" /> },
              { path: "cms/consent", element: <Navigate replace to="/cms/sites?view=consent" /> },
              { path: "cms/chat/corpus", element: <Navigate to="/cms/chat/messages" replace /> },
              { path: "cms/chat/cards", element: <Navigate to="/cms/chat/messages" replace /> },
              { path: "cms/chat/choices", element: <Navigate to="/cms/chat/submissions" replace /> },
              { path: "internal", element: <Navigate to="/internal/cache" replace /> },
              { path: "internal/storage/files", element: <Navigate to="/internal/storage?view=files" replace /> },
              { path: "internal/enums", element: <Navigate to="/internal/enum" replace /> },
              { path: "*", lazy: lazyComponent(() => import("@admin/app/pages/not-found-page").then((mod) => ({ default: mod.NotFoundPage }))) },
            ],
          },
        ],
      },
    ],
  },
])
