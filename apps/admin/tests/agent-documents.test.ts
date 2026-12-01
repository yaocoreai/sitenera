import assert from "node:assert/strict"
import { createServer } from "node:http"
import { readFileSync, readdirSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { matchRoutes } from "react-router"
import { agentGuidePages, agentGuidePath, loadAgentPages, resolveAgentPage } from "../src/common/agent/pages.ts"
import { adminAgentRoutes } from "../src/config/routes.ts"
import { agentDocuments } from "../src/config/agent.ts"
import { buildAgentDocuments } from "../src/features/admin/agent/documents.ts"
import { createAgentDocumentHandler, createDevelopmentAgentDocumentHandler } from "../src/features/admin/agent/route.ts"

const contracts = JSON.parse(
  readFileSync(new URL("../src/features/admin/agent/contracts.json", import.meta.url), "utf8"),
) as Record<string, string[]>

test("Admin Agent guides link to every included contract group and a valid document", async () => {
  const { documents } = await buildAgentDocuments("https://site.example")
  const assigned = new Set<string>(agentDocuments.flatMap((guide) => guide.contracts))
  assert.deepEqual([...assigned].sort(), Object.keys(contracts).sort())

  const index = documents["/llms.txt"]!
  for (const guide of agentDocuments) {
    const path = `/llms/${guide.slug}.txt`
    assert.ok(index.includes(`(${path})`), path)
    const text = documents[path]!
    assert.match(text, /^# /)
    for (const module of guide.contracts) {
      for (const operation of contracts[module]!) assert.ok(text.includes(operation), path)
    }
  }
  for (const [path, text] of Object.entries(documents)) {
    assert.doesNotMatch(text, /[^\x09\x0a\x0d\x20-\x7e]/, path)
    for (const match of text.matchAll(/\]\((\/llms\/[a-z0-9-]+\.txt)\)/g)) {
      assert.ok(Object.hasOwn(documents, match[1]!), `${path} references ${match[1]}`)
    }
  }
  assert.match(documents["/llms/cms-files.txt"]!, /PATCH \/_\/admin\/cms-file\/update/)
  assert.match(documents["/llms/cms-files.txt"]!, /expectedRevision: integer/)
  assert.match(documents["/llms/cms-files.txt"]!, /JSON `data`/)
  assert.match(documents["/llms/event.txt"]!, /replayed: number; dispatched: number; dispatchFailed: number; waiting: number/)
})

test("Admin pages, client requests, and guide examples match the Agent contracts", async () => {
  const router = ["../src/app/router.tsx", "../src/config/routes.ts"].map((file) =>
    readFileSync(new URL(file, import.meta.url), "utf8")).join("\n")
  const sourceRoot = new URL("../src/", import.meta.url).href
  const manualFolders = new Set(agentDocuments.map(({ source, moduleUrl }) => new URL(source, moduleUrl).href.slice(sourceRoot.length).split("/agent/")[0]))
  const sharedManuals: Record<string, string> = {
    "features/install": "features/admin/login",
    "features/cms/sync": "features/cms/modules",
  }
  for (const [, folder] of router.matchAll(/import\("@admin\/(features\/[^"]+)\/pages\//g)) {
    assert.ok(manualFolders.has(sharedManuals[folder!] ?? folder!), `Missing Admin Agent guide for ${folder}`)
  }

  const { documents } = await buildAgentDocuments("https://site.example")
  const operations = new Set(Object.values(contracts).flatMap((group) =>
    group.flatMap((section) => [...section.matchAll(/^### `([^\n`]+)`$/gm)].map((match) => match[1])),
  ))
  for (const [path, guide] of Object.entries(documents)) {
    for (const [, method, endpoint] of guide.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/_\/(?:admin|public)\/[a-z0-9/-]+)/g)) {
      assert.ok(operations.has(`${method} ${endpoint}`), `${path} references an unregistered operation: ${method} ${endpoint}`)
    }
  }
  const modules = new URL("../src/api/modules/", import.meta.url)
  for (const filename of readdirSync(modules).filter((name) => name.endsWith(".ts"))) {
    const source = readFileSync(new URL(filename, modules), "utf8")
    for (const [, method, path] of source.matchAll(/"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"((?:admin|public)\/[a-z0-9/-]+)"/g)) {
      assert.ok(operations.has(`${method} /_/${path}`), `${filename} uses an undocumented Service operation: ${method} ${path}`)
    }
  }
})

test("Admin Shell routes and Agent guides share the full page and view mapping", async () => {
  const routes = await loadAgentPages(adminAgentRoutes)
  assert.equal(new Set(routes.map(({ path }) => path)).size, routes.length)
  for (const route of routes) {
    assert.ok(route.instructions?.trim(), route.path)
    assert.doesNotMatch(route.instructions, /\p{Script=Han}/u, route.path)
  }
  const resolve = (id: string, search: URLSearchParams, params: Readonly<Record<string, string | undefined>>) => {
    const route = routes.find((candidate) => candidate.id === id)
    assert.ok(route, id)
    return resolveAgentPage(id, route, search, params)
  }

  const { documents } = await buildAgentDocuments("https://site.example")
  const index = documents["/llms.txt"]!
  const linked = new Set<string>()
  const prompts = new Set<string>()
  for (const { slug } of agentDocuments) {
    const guidePath = agentGuidePath(slug)
    assert.ok(index.includes(`(${guidePath})`), slug)
    for (const { id, path, feature, view } of agentGuidePages(routes, slug)) {
      const concretePath = path.replace(/:moduleId\b/, "products")
      const url = new URL(concretePath, "https://admin.example")
      const match = matchRoutes(routes, url.pathname)?.at(-1)
      assert.equal(match?.route.id, id, path)
      const result = resolveAgentPage(id, match!.route, url.searchParams, match!.params)
      assert.equal(result.guidePath, guidePath, path)
      assert.equal(result.feature, feature, path)
      assert.equal(result.view, view, path)
      const instruction = (view ? match!.route.views?.[view]?.instructions : undefined) ?? match!.route.instructions
      assert.ok(instruction, path)
      assert.doesNotMatch(result.instructions, /\p{Script=Han}/u, path)
      assert.ok(result.instructions.endsWith(instruction), path)
      assert.ok(!prompts.has(instruction), `Reused Admin Agent prompt for ${path}`)
      prompts.add(instruction)
      assert.ok(documents[guidePath]?.includes(`\`${path}\``), path)
      linked.add(id)
    }
  }
  assert.deepEqual([...linked].sort(), routes.map(({ id }) => id).sort())
  assert.deepEqual(
    resolve("cms-modules-entries", new URLSearchParams("token=ignored"), { moduleId: "products", unrelated: "omitted" }).params,
    { moduleId: "products" },
  )
  assert.equal(resolve("cms-seo", new URLSearchParams("section=merchant"), {}).guideSlug, "cms-seo-audit")
  assert.equal(resolve("cms-sites", new URLSearchParams("view=unknown"), {}).view, "audit")
  assert.equal(resolve("internal-storage", new URLSearchParams("view=files"), {}).view, "files")
  assert.equal(resolve("internal-queue", new URLSearchParams("view=executions"), {}).view, "executions")
  assert.equal(resolve("internal-email", new URLSearchParams("view=test"), {}).view, "account")
  assert.equal(resolve("cms-search-performance", new URLSearchParams("section=active"), {}).view, "active")
  assert.equal(resolve("account-credentials", new URLSearchParams("tab=unknown"), {}).view, "agent")
  assert.equal(resolve("internal-payment", new URLSearchParams("mode=unknown"), {}).view, "live")
  assert.equal(resolve("cms-sync", new URLSearchParams("mode=unknown"), {}).view, "add")
})

test("Admin development documents can be read without Service authentication", async () => {
  const read = createDevelopmentAgentDocumentHandler({ "/llms.txt": "# Index" })
  const index = await read("/llms.txt", "GET", null)
  assert.equal(index.status, 200)
  assert.equal(await index.text(), "# Index")
  assert.equal((await read("/llms/unknown.txt", "GET", null)).status, 404)
})

test("Admin development reads a refreshed contract without restarting its document handler", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "admin-agent-documents-"))
  context.after(() => rm(root, { recursive: true, force: true }))
  const agent = "src/features/admin/agent"
  const modules = readdirSync(new URL("../src/features/", import.meta.url), { recursive: true })
    .filter((filename) => filename.endsWith("/agent.ts"))
    .map((filename) => `src/features/${filename}`)
  for (const source of [
    "package.json", "src/config/agent.ts", "src/common/agent/documents.ts", ...modules, "src/config/routes.ts", "src/common/agent/pages.ts", "src/common/agent/views.ts",
    `${agent}/documents.ts`, `${agent}/route.ts`,
    "src/features/internal/translation/agent/llms.md",
  ]) {
    const destination = join(root, source)
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(new URL(`../${source}`, import.meta.url), destination)
  }
  const path = join(root, agent, "contracts.json")
  await writeFile(path, JSON.stringify({ translation: ["Initial contract"] }))
  const { loadAgentDocuments } = await import(pathToFileURL(join(root, agent, "documents.ts")).href)
  const read = createDevelopmentAgentDocumentHandler(await loadAgentDocuments())
  assert.match(await (await read("/llms/translation.txt", "GET", null)).text(), /Initial contract/)
  const next = join(root, agent, "next.json")
  await writeFile(next, JSON.stringify({ translation: ["Refreshed contract"] }))
  await rename(next, path)
  const body = await (await read("/llms/translation.txt", "GET", null)).text()
  assert.match(body, /Refreshed contract/)
  assert.doesNotMatch(body, /Initial contract/)
  await writeFile(path, "{")
  await assert.rejects(read("/llms/translation.txt", "GET", null), SyntaxError)
  await writeFile(path, JSON.stringify({ translation: ["Recovered contract"] }))
  const guide = join(root, "src/features/internal/translation/agent/llms.md")
  await writeFile(guide, "# Updated guide")
  const recovered = await (await read("/llms/translation.txt", "GET", null)).text()
  assert.match(recovered, /^# Updated guide/)
  assert.match(recovered, /Recovered contract/)
})

test("Admin Agent documents are private even after successful reads", async (context) => {
  let active = true
  let verifications = 0
  const upstream = createServer((request, response) => {
    assert.equal(request.url, "/_/admin/admin-profile/read")
    assert.equal(request.headers.cookie, undefined)
    verifications += 1
    if (request.headers.authorization === "Bearer agt-redirect") {
      response.writeHead(302, { Location: "/untrusted" }).end()
      return
    }
    if (request.headers.authorization !== "Bearer agt-valid" || !active) {
      response.writeHead(401).end()
      return
    }
    response.writeHead(200, { "Content-Type": "application/json" })
    response.end(JSON.stringify({ data: { id: "admin", status: "active" }, error: null }))
  })
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  context.after(() => upstream.close())

  const serviceOrigin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  const documents = { "/llms.txt": "# Index", "/llms/cms-files.txt": "# Files" }
  const handleDocument = createAgentDocumentHandler({ serviceOrigin, documents })
  const read = (path: string, authorization: string | null, method = "GET") =>
    handleDocument(path, method, authorization)

  for (const [path, token, method] of [
    ["/llms.txt", null, "GET"],
    ["/llms/cms-files.txt", "Bearer browser-session", "GET"],
    ["/llms/unknown.txt", "Bearer agt-valid", "GET"],
    ["/llms.txt", "Bearer agt-valid", "POST"],
  ] as const) {
    const response = await read(path, token, method)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get("Cache-Control"), "private, no-store")
    assert.equal(await response.text(), "")
  }
  assert.equal(verifications, 0)
  assert.equal((await read("/llms.txt", "Bearer agt-wrong")).status, 404)
  assert.equal((await read("/llms.txt", "Bearer agt-redirect")).status, 404)

  const index = await read("/llms.txt", "Bearer agt-valid")
  assert.equal(index.status, 200)
  assert.equal(index.headers.get("Content-Type"), "text/plain; charset=utf-8")
  assert.equal(index.headers.get("Cache-Control"), "private, no-store")
  assert.equal(await index.text(), "# Index")
  assert.equal(await (await read("/llms/cms-files.txt", "Bearer agt-valid")).text(), "# Files")

  const head = await read("/llms.txt", "Bearer agt-valid", "HEAD")
  assert.equal(head.status, 200)
  assert.equal(await head.text(), "")

  active = false
  const revoked = await read("/llms.txt", "Bearer agt-valid")
  assert.equal(revoked.status, 404)
  assert.equal(await revoked.text(), "")
  assert.equal(verifications, 6)
})

test("assistant guide tickets only open their registered guide in development and production", async (context) => {
  const checks: { slug: string; ticket: string }[] = []
  let valid = true
  const upstream = createServer(async (request, response) => {
    assert.equal(request.method, "POST")
    assert.equal(request.url, "/_/public/admin-assistant/guide-check")
    assert.equal(request.headers.authorization, undefined)
    let body = ""
    for await (const chunk of request) body += String(chunk)
    const { slug, ticket } = JSON.parse(body)
    checks.push({ slug, ticket })
    response.writeHead(valid && ticket === `adg-fixture-${slug}` ? 204 : 404).end()
  })
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  context.after(() => upstream.close())

  const serviceOrigin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  const documents = { "/llms.txt": "# Index", "/llms/queue.txt": "# Queue" }
  const handlers = [
    createAgentDocumentHandler({ serviceOrigin, documents }),
    createDevelopmentAgentDocumentHandler(documents, serviceOrigin),
  ]
  for (const handle of handlers) {
    valid = true
    checks.length = 0
    assert.equal((await handle("/llms/assistant/queue.txt", "GET", null)).status, 404)
    assert.equal((await handle("/llms/assistant/index.txt", "GET", "Bearer agt-fixture")).status, 404)
    assert.equal((await handle("/llms/assistant/missing.txt", "GET", "Bearer adg-fixture-missing")).status, 404)
    assert.deepEqual(checks, [])
    assert.equal((await handle("/llms/assistant/queue.txt", "GET", "Bearer adg-fixture-index")).status, 404)
    const index = await handle("/llms/assistant/index.txt", "GET", "Bearer adg-fixture-index")
    assert.equal(index.status, 200)
    assert.equal(await index.text(), "# Index")
    const guide = await handle("/llms/assistant/queue.txt", "GET", "Bearer adg-fixture-queue")
    assert.equal(guide.status, 200)
    assert.equal(await guide.text(), "# Queue")
    valid = false
    const revoked = await handle("/llms/assistant/queue.txt", "GET", "Bearer adg-fixture-queue")
    assert.equal(revoked.status, 404)
    assert.equal(await revoked.text(), "")
    assert.deepEqual(checks.map(({ slug }) => slug), ["queue", "index", "queue", "queue"])
  }
})
