export const agentIndexPath = "/llms.txt"
export const assistantIndexSlug: string = "index"
const assistantGuidePath = /^\/llms\/assistant\/([a-z0-9]+(?:-[a-z0-9]+)*)\.txt$/

export function isAgentDocumentPath(path: string) {
  return path === agentIndexPath || path === "/llms" || path.startsWith("/llms/")
}

export type AgentDocumentSources = Readonly<Record<string, string | (() => string)>>

type AgentDocumentBundle = Readonly<{
  serviceOrigin: string
  documents: Readonly<Record<string, string>>
}>

export type AgentDocumentHandler = (path: string, method: string, authorization: string | null) => Promise<Response>

const cacheHeaders = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Vary": "Authorization",
}

export function createAgentDocumentHandler({ serviceOrigin, documents }: AgentDocumentBundle): AgentDocumentHandler {
  return (path, method, authorization) =>
    readAssistantGuide(path, method, authorization, documents, serviceOrigin) ??
    respondWithDocument(path, method, documents, () => verifyAgent(serviceOrigin, authorization))
}

export function createDevelopmentAgentDocumentHandler(documents: AgentDocumentSources, serviceOrigin?: string): AgentDocumentHandler {
  return (path, method, authorization) =>
    readAssistantGuide(path, method, authorization, documents, serviceOrigin) ?? respondWithDocument(path, method, documents)
}

function readAssistantGuide(path: string, method: string, authorization: string | null, documents: AgentDocumentSources, serviceOrigin?: string) {
  const slug = assistantGuidePath.exec(path)?.[1]
  if (!slug) return undefined
  return respondWithDocument(slug === assistantIndexSlug ? agentIndexPath : `/llms/${slug}.txt`, method, documents,
    () => serviceOrigin ? verifyAssistantGuide(serviceOrigin, slug, authorization) : Promise.resolve(false))
}

async function respondWithDocument(
  path: string,
  method: string,
  documents: AgentDocumentSources,
  authorize?: () => Promise<boolean>,
): Promise<Response> {
  if (
    (method !== "GET" && method !== "HEAD") ||
    !Object.hasOwn(documents, path) ||
    (authorize && !await authorize())
  ) {
    return new Response(null, { status: 404, headers: cacheHeaders })
  }

  const document = documents[path]!
  const body = method === "HEAD" ? null : typeof document === "function" ? document() : document
  return new Response(body, {
    headers: {
      ...cacheHeaders,
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

async function verifyAgent(serviceOrigin: string, authorization: string | null) {
  const token = /^Bearer\s+([^\s,]+)$/i.exec(authorization?.trim() ?? "")?.[1]
  if (!token?.startsWith("agt-")) return false
  try {
    const response = await fetch(new URL("/_/admin/admin-profile/read", serviceOrigin), {
      headers: { Authorization: `Bearer ${token}`, "Cache-Control": "no-store" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return false
    }
    const profile = await response.json() as {
      error?: unknown
      data?: { id?: unknown; status?: unknown }
    } | null
    return profile?.error === null && typeof profile.data?.id === "string" && profile.data.status === "active"
  } catch {
    return false
  }
}

async function verifyAssistantGuide(serviceOrigin: string, slug: string, authorization: string | null) {
  const ticket = /^Bearer\s+(adg-[a-zA-Z0-9._-]{1,1020})$/i.exec(authorization?.trim() ?? "")?.[1]
  if (!ticket || slug.length > 128) return false
  try {
    const response = await fetch(new URL("/_/public/admin-assistant/guide-check", serviceOrigin), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify({ slug, ticket }),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    })
    await response.body?.cancel()
    return response.status === 204
  } catch {
    return false
  }
}
