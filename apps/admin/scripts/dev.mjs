import { createServer } from "node:http"
import { resolve } from "node:path"
import { createServer as createFrontend } from "vite"
import { loadAgentDocuments } from "../src/features/admin/agent/documents.ts"
import { createNodeAgentHandler } from "../src/features/admin/agent/node.ts"
import { createDevelopmentAgentDocumentHandler } from "../src/features/admin/agent/route.ts"

const server = createServer()
const frontend = await createFrontend({
  configFile: resolve(import.meta.dirname, "../vite.config.ts"),
  mode: process.argv[2] ?? "standalone",
  server: { middlewareMode: true, ws: { server } },
})
const serviceOrigin = JSON.parse(frontend.config.define["import.meta.env.SERVICE_ORIGINS"])
const serveAgent = createNodeAgentHandler(createDevelopmentAgentDocumentHandler(await loadAgentDocuments(), serviceOrigin))

server.on("request", (request, response) => {
  if (!serveAgent(request, response)) frontend.middlewares(request, response)
})
server.on("close", () => void frontend.close())
server.listen(Number(process.env.PORT ?? 3001), "0.0.0.0", () => {
  console.log(`Admin development listening on http://localhost:${server.address().port}`)
})
