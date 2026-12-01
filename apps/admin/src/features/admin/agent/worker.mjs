import bundle from "../../../../.agent-build/cloudflare.json"
import { createAgentDocumentHandler, isAgentDocumentPath } from "./route.ts"

const serveDocument = createAgentDocumentHandler(bundle)

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (!isAgentDocumentPath(pathname)) return env.ASSETS.fetch(request)
    return serveDocument(pathname, request.method, request.headers.get("Authorization"))
  },
}
