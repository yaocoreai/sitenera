import type { ComponentType } from "react"
import type { AgentGuide } from "./documents.ts"
import type { AgentContextFactory } from "./runtime.ts"

type AgentFeature<Slug extends string> = Readonly<{
  feature: string
  guideSlug: Slug
  instructions?: string
}>

export type AgentView<Slug extends string> = Readonly<{
  search: string
  feature?: string
  guideSlug?: Slug
  instructions?: string
}>

export type AgentPage<Slug extends string = string> = AgentFeature<Slug> & Readonly<{
  loadContext?: () => Promise<AgentContextFactory>
  params?: readonly string[]
  readView?: (search: URLSearchParams) => string
  views?: Readonly<Record<string, AgentView<Slug>>>
}>

export function defineAgentPage<Slug extends string>(
  guide: Pick<AgentGuide<Slug>, "slug" | "summary" | "instructions">,
  feature: string,
  options?: Omit<AgentPage<Slug>, "feature" | "guideSlug">,
): AgentPage<Slug> {
  return { ...options, feature, guideSlug: guide.slug, instructions: options?.instructions ?? guide.instructions ?? guide.summary }
}

export type AdminPageLoader = () => Promise<{ default: ComponentType; adminI18nScene?: string } | undefined>

export type AdminAgentRoute = Readonly<{
  path: string
  layout?: "workspace"
  loadPage: AdminPageLoader
  loadAgent: () => Promise<AgentPage>
}>

type ResolvedAgentRoute = AgentPage & Readonly<{ id: string; path: string }>

export function agentRouteId(path: string) {
  return path.split("/").filter((part) => part && !part.startsWith(":")).join("-")
}

export async function loadAgentPages(routes: readonly AdminAgentRoute[]): Promise<ResolvedAgentRoute[]> {
  const ids = new Set<string>()
  return Promise.all(routes.map(async ({ path, loadAgent }) => {
    const id = agentRouteId(path)
    if (!id || ids.has(id)) throw new Error(`Duplicate or invalid Admin Agent route: ${path}`)
    ids.add(id)
    return { ...await loadAgent(), id, path }
  }))
}

export function agentGuidePath(slug: string) {
  return `/llms/${slug}.txt` as const
}

export function resolveAgentPage(
  id: string,
  page: AgentPage,
  search: URLSearchParams,
  routeParams: Readonly<Record<string, string | undefined>>,
) {
  const view = page.readView?.(search)
  const selected = view ? page.views?.[view] : undefined
  const guideSlug = selected?.guideSlug ?? page.guideSlug
  const params = Object.fromEntries((page.params ?? []).flatMap((key) =>
    routeParams[key] === undefined ? [] : [[key, routeParams[key]]],
  ))
  return {
    pageId: id,
    feature: selected?.feature ?? page.feature,
    view,
    params,
    guideSlug,
    guidePath: agentGuidePath(guideSlug),
    instructions: [`Current Admin page: ${id.replaceAll("-", " ")}.`, view ? `Active view: ${view}.` : undefined, selected?.instructions ?? page.instructions].filter(Boolean).join(" "),
  }
}

export function agentGuidePages(pages: readonly ResolvedAgentRoute[], slug: string) {
  return pages.flatMap<{ id: string; path: string; feature: string; view?: string }>((page) => {
    const { id } = page
    const views = Object.entries(page.views ?? {})
    if (views.length === 0) {
      return page.guideSlug === slug ? [{ id, path: page.path, feature: page.feature }] : []
    }
    return views.flatMap(([view, item]) => (item.guideSlug ?? page.guideSlug) === slug ? [{
      id,
      path: page.path + item.search,
      feature: item.feature ?? page.feature,
      view,
    }] : [])
  })
}
