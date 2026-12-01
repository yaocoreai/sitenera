import { defineAgentGuide, defineAgentModule } from "../../../common/agent/documents.ts"

const guide = defineAgentGuide("onboarding", {
  title: "Sign-in, identity, and installation",
  summary: "Sign in, complete challenges, recover passwords, and initialize a site.",
  source: "./agent/llms.md",
  contracts: ["public/install", "public/admin-session", "public/admin-profile", "public/identity", "public/challenge"],
})

export default defineAgentModule(import.meta.url, [guide])
