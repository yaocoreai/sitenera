import { readFileSync, statSync } from "node:fs"
import { agentGuidePages, agentGuidePath, loadAgentPages } from "../../../common/agent/pages.ts"
import { adminAgentRoutes } from "../../../config/routes.ts"
import { agentDocuments, agentIntroduction } from "../../../config/agent.ts"
import { agentIndexPath, assistantIndexSlug, type AgentDocumentSources } from "./route.ts"

const contractPath = new URL("./contracts.json", import.meta.url)

type ApiContracts = Readonly<Record<string, readonly string[]>>

function readApiContracts(): ApiContracts {
  return JSON.parse(readFileSync(contractPath, "utf8")) as ApiContracts
}

export async function loadAgentDocuments(): Promise<AgentDocumentSources> {
  let cached: { version: string; contracts: ApiContracts } | undefined
  return createDocuments(() => {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(contractPath, { bigint: true })
    const version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`
    if (cached?.version !== version) cached = { version, contracts: readApiContracts() }
    return cached.contracts
  })
}

async function createDocuments(readContracts: () => ApiContracts): Promise<AgentDocumentSources> {
  const agentPages = await loadAgentPages(adminAgentRoutes)
  const guideSlugs = new Set<string>(agentDocuments.map(({ slug }) => slug))
  for (const page of agentPages) {
    for (const slug of [page.guideSlug, ...Object.values(page.views ?? {}).map((view) => view.guideSlug ?? page.guideSlug)]) {
      if (!guideSlugs.has(slug)) throw new Error(`Unknown Agent guide for ${page.path}: ${slug}`)
    }
  }
  const documents: Record<string, string | (() => string)> = {}
  const links: string[] = []
  for (const { slug, title, summary, source, moduleUrl, contracts } of agentDocuments) {
    if (slug === assistantIndexSlug) throw new Error(`Reserved Agent document slug: ${slug}`)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`Invalid Agent document slug: ${slug}`)
    const path = agentGuidePath(slug)
    if (Object.hasOwn(documents, path)) throw new Error(`Duplicate Agent document slug: ${slug}`)
    const pages = agentGuidePages(agentPages, slug)
    const pageSection = pages.length ? [
      "## Applicable Admin pages", "",
      ...pages.map(({ id, path, feature, view }) =>
        `- \`${path}\` - Page \`${id}\` - Feature \`${feature}\`${view ? ` - View \`${view}\`` : ""}`,
      ),
    ].join("\n") : ""
    documents[path] = () => {
      const guide = [readFileSync(new URL(source, moduleUrl), "utf8").trimEnd(), pageSection].filter(Boolean).join("\n\n")
      if (!contracts.length) return `${guide}\n`
      const apiContracts = readContracts()
      const references = contracts.flatMap((module) => {
        const operations = apiContracts[module]
        if (!operations?.length) throw new Error(`Missing Agent API contract: ${module}`)
        return operations
      })
      return `${guide}\n\n## API parameters and responses\n\n${references.join("\n\n")}\n`
    }
    links.push(`- [${title}](${path}): ${summary}`)
  }
  documents[agentIndexPath] = `${agentIntroduction.trim()}\n\n## Feature guides\n\n${links.join("\n")}\n`
  return documents
}

export async function buildAgentDocuments(serviceOrigin: string) {
  const apiContracts = readApiContracts()
  const documents = Object.fromEntries(Object.entries(await createDocuments(() => apiContracts)).map(([path, document]) => [
    path, typeof document === "function" ? document() : document,
  ]))
  return { serviceOrigin, documents }
}
