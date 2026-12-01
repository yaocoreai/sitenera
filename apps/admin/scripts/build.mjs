import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { build, loadEnv } from "vite"
import { firstServiceOrigin } from "../src/api/http/first-service-origin.ts"
import { buildAgentDocuments } from "../src/features/admin/agent/documents.ts"

const mode = process.argv[2]
if (!["standalone", "container", "cloudflare"].includes(mode)) {
  throw new Error("Expected an Admin build mode: standalone, container, or cloudflare")
}

const adminRoot = resolve(import.meta.dirname, "..")
const env = loadEnv(mode, resolve(adminRoot, "../.."), "")
const origin = firstServiceOrigin(process.env.SERVICE_ORIGINS || env.SERVICE_ORIGINS)
const documents = await buildAgentDocuments(origin)
await build({ configFile: resolve(adminRoot, "vite.config.ts"), mode })

const output = resolve(adminRoot, ".agent-build")
mkdirSync(output, { recursive: true })
writeFileSync(resolve(output, `${mode}.json`), JSON.stringify(documents))
