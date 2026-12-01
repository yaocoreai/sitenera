import type { IncomingMessage, ServerResponse } from "node:http"
import { isAgentDocumentPath, type AgentDocumentHandler } from "./route.ts"

export function createNodeAgentHandler(handleDocument: AgentDocumentHandler) {
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const path = request.url?.split("?", 1)[0] ?? ""
    if (!isAgentDocumentPath(path)) return false
    void handleDocument(path, request.method ?? "", request.headers.authorization ?? null)
      .then(async (result) => {
        const body = result.body ? await result.text() : undefined
        response.writeHead(result.status, Object.fromEntries(result.headers))
        response.end(body)
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500, { "Cache-Control": "no-store" })
        response.end()
      })
    return true
  }
}
