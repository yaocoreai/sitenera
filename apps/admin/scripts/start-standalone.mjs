import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { resolve } from "node:path"
import serveStatic from "serve-static"
import { createNodeAgentHandler } from "../src/features/admin/agent/node.ts"
import { createAgentDocumentHandler } from "../src/features/admin/agent/route.ts"

const root = resolve(import.meta.dirname, "../../../deploy/standalone/admin")
const bundle = JSON.parse(readFileSync(new URL("../.agent-build/standalone.json", import.meta.url), "utf8"))
const serveAgent = createNodeAgentHandler(createAgentDocumentHandler(bundle))
const staticFiles = serveStatic(root, {
  cacheControl: false,
  redirect: false,
  setHeaders(response) {
    response.setHeader("Cache-Control", "no-cache")
  },
})

const server = createServer((request, response) => {
  if (serveAgent(request, response)) return
  const missing = (status = 404) => response.writeHead(status, { "Cache-Control": "no-store" }).end()
  staticFiles(request, response, (staticError) => {
    if (staticError) return missing(staticError.status ?? 500)
    if (request.method !== "GET" && request.method !== "HEAD") return missing()
    if (request.url?.startsWith("/assets/") || request.url?.startsWith("/.")) return missing()
    const accept = request.headers.accept
    if (accept && !accept.includes("text/html") && !accept.includes("*/*")) return missing()
    request.url = "/index.html"
    staticFiles(request, response, (error) => missing(error?.status ?? 404))
  })
})
server.listen(Number(process.env.PORT ?? 3001), "0.0.0.0", () => {
  console.log(`Admin listening on http://localhost:${server.address().port}`)
})
