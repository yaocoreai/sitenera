import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, normalizePath } from "vite"
import { blockDemoArtifacts, blockDemoModules } from "../../scripts/production-demo-boundary.mjs"
import { sliderCaptchaEnglish } from "../../scripts/slider-captcha-english.mjs"
import { assertPrivateStorageDirectory, denyDevDirectory, devPrivateFiles } from "../../scripts/dev-private-files.mjs"

import { firstServiceOrigin } from "./src/api/http/first-service-origin.ts"
import { adminIconPath } from "./src/api/http/admin-icon-path.ts"
import { locales, localeStorageKey } from "./src/common/i18n/locale-config.ts"
import { i18nPlugin } from "./scripts/i18n/vite.ts"
import { sceneDescriptions, skipAdminI18nPath } from "./scripts/i18n/descriptions.ts"

const adminRoot = import.meta.dirname
const sourceRoot = resolve(adminRoot, "src")
const repoRoot = resolve(adminRoot, "../..")

function adminOutDir(mode: string) {
  if (mode === "container") return resolve(repoRoot, "deploy/container/admin/html")
  if (mode === "cloudflare") return resolve(repoRoot, "deploy/cloudflare/admin")
  return resolve(repoRoot, "deploy/standalone/admin")
}

function adminIndexHtml(origin: string) {
  const href = new URL(adminIconPath, origin).href
  return {
    name: "admin-index-html",
    transformIndexHtml(html: string) {
      return html
        .replace("__ADMIN_LOCALE_STORAGE_KEY__", localeStorageKey)
        .replace("__ADMIN_LOCALES__", JSON.stringify(locales))
        .replace(
          '<link rel="icon" type="image/svg+xml" href="/assets/sitenera.svg" />',
          `<link rel="icon" href="${href}" />`,
        )
    },
  }
}

function keepOutputPlaceholder(outDir: string, mode: string) {
  return {
    name: "keep-output-placeholder",
    apply: "build" as const,
    writeBundle() {
      writeFileSync(resolve(outDir, ".gitkeep"), "")
      if (mode !== "cloudflare") return
      writeFileSync(
        resolve(outDir, "_headers"),
        [
          "/index.html",
          "  Cache-Control: no-cache",
          "",
          "/assets/*",
          "  Cache-Control: public, max-age=31536000, immutable",
          "",
        ].join("\n"),
      )
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, repoRoot, "")
  const serviceOrigins = firstServiceOrigin(process.env.SERVICE_ORIGINS || env.SERVICE_ORIGINS)
  const outDir = adminOutDir(mode)
  const storageSetting = (process.env.STORAGE_DIR ?? env.STORAGE_DIR)?.trim()
  const storageDirectory = storageSetting ? resolve(repoRoot, storageSetting) : undefined
  if (storageDirectory) assertPrivateStorageDirectory(storageDirectory, resolve(sourceRoot, "public"))

  return {
    root: sourceRoot,
    envDir: repoRoot,
    cacheDir: resolve(repoRoot, "node_modules/.vite", command === "serve" ? `admin-${mode}-${process.env.PORT ?? "3001"}` : "admin"),
    plugins: [
      sliderCaptchaEnglish(),
      blockDemoModules(),
      blockDemoArtifacts(),
      i18nPlugin({
        root: sourceRoot,
        descriptions: sceneDescriptions,
        runtime: "@admin/common/i18n/react",
        skip: skipAdminI18nPath,
      }),
      react(), tailwindcss(), adminIndexHtml(serviceOrigins), keepOutputPlaceholder(outDir, mode),
    ],
    optimizeDeps: {
      entries: [
        "index.html",
        "features/cms/form/rich-text-control.tsx",
        "common/editor/rich-text/rich-text-editor-impl.tsx",
        "common/editor/tiptap/tiptap-editor-impl.tsx",
      ],
      include: [
        "@tiptap/core",
        "@tiptap/react",
        "@tiptap/starter-kit",
        "@tiptap/extension-color",
        "@tiptap/extension-font-family",
        "@tiptap/extension-highlight",
        "@tiptap/extension-image",
        "@tiptap/extension-link",
        "@tiptap/extension-placeholder",
        "@tiptap/extension-table",
        "@tiptap/extension-task-item",
        "@tiptap/extension-task-list",
        "@tiptap/extension-text-align",
        "@tiptap/extension-text-style",
        "@tiptap/extension-youtube",
        "@tiptap/pm/history",
        "@tiptap/pm/model",
        "@tiptap/pm/state",
        "@tiptap/pm/tables",
        "@tiptap/pm/transform",
      ],
    },
    resolve: {
      alias: {
        "@admin": sourceRoot,
      },
    },
    define: {
      "import.meta.env.SERVICE_ORIGINS": JSON.stringify(serviceOrigins),
    },
    server: {
      port: 3001,
      strictPort: true,
      fs: {
        deny: [
          ...devPrivateFiles,
          ...(storageDirectory ? denyDevDirectory(storageDirectory) : []),
          normalizePath(resolve(sourceRoot, "config/agent.ts")),
          "**/features/admin/agent/**", "**/features/**/agent/**/*.md", "**/.agent-build/**",
        ],
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rolldownOptions: {
        output: { charset: "ascii" },
        treeshake: {
          moduleSideEffects(id) {
            const path = id.replaceAll("\\", "/")
            if (path.includes("/features/internal/storage/")) return false
            if (path.includes("/features/cms/")) return false
            if (path.includes("/features/install/lib/install-api.ts")) return false
            if (path.includes("/common/i18n/")) return false
            return undefined
          },
        },
      },
    },
  }
})
