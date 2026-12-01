import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { createNodeAgentHandler } from "./node.ts"
import { agentIndexPath, createAgentDocumentHandler } from "./route.ts"

const bundle = JSON.parse(readFileSync(new URL("./container.json", import.meta.url), "utf8"))
if (typeof bundle.documents?.[agentIndexPath] !== "string" || !bundle.documents[agentIndexPath].trim()) {
  throw new Error("Admin Agent document index is missing")
}
const serveAgent = createNodeAgentHandler(createAgentDocumentHandler(bundle))

createServer((request, response) => {
  if ((request.method === "GET" || request.method === "HEAD") && request.url?.split("?", 1)[0] === "/healthz") {
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
    response.end(request.method === "HEAD" ? undefined : "ok\n")
    return
  }
  if (serveAgent(request, response)) return
  response.writeHead(404, { "Cache-Control": "private, no-store" }).end()
}).listen(3041, "127.0.0.1")
