import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"
import { defineAgentPage } from "../../../common/agent/pages.ts"
import { storageTabs } from "../../../common/agent/views.ts"

const guide = defineAgentGuide("storage", {
  title: "Storage and uploads",
  summary: "Manage mounts, folders, objects, signed downloads, and multipart uploads.",
  source: "./agent/llms.md",
  contracts: ["storage", "public/storage"],
})

export default defineAgentModule(import.meta.url, [guide])

export const pageAgent = defineAgentPage(guide, "storage", {
  ...storageTabs,
  views: {
    overview: { ...storageTabs.views.overview, instructions: "Review storage mounts and usage before choosing where an operation should run." },
    files: { ...storageTabs.views.files, instructions: "Verify the mount and current folder before working with an object or a signed download." },
  },
})
