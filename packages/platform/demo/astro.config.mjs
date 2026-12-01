import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "astro/config";
import { isRunnableDevEnvironment } from "vite";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { devPrivateFiles } from "../../../scripts/dev-private-files.mjs";
import { sliderCaptchaEnglish } from "../../../scripts/slider-captcha-english.mjs";
import { resolveDemoThemeDirectory } from "./theme-directory.mjs";
import { devSectionLoader } from "../theme/section-loader-vite.mjs";

const workspace = resolve(import.meta.dirname, "../../..");
const platform = resolve(import.meta.dirname, "..");
const theme = resolveDemoThemeDirectory(resolve(workspace, "packages"), process.env.THEME_DIR);
const mocks = resolve(theme.directory, "mocks");
const mockRouteFile = resolve(mocks, "routes.mjs");
const mockRoutes = existsSync(mockRouteFile) ? (await import(pathToFileURL(mockRouteFile).href)).default : [];
const sections = resolve(theme.directory, "sections");
const templates = resolve(theme.directory, "templates");
const themeCatalog = resolve(platform, "theme/catalog.ts");
const templateLoader = resolve(platform, "theme/template-loader.ts");
const templateSettings = resolve(platform, "theme/template-settings.ts");
const sectionSettingKeys = resolve(platform, "theme/section-setting-keys.ts");
const devRenderSettings = resolve(import.meta.dirname, "src/render-settings-dev.ts");
const devSources = new Map([
  [themeCatalog, resolve(import.meta.dirname, "src/theme-catalog-dev.ts")],
  [templateLoader, resolve(import.meta.dirname, "src/template-loader-dev.ts")],
  [templateSettings, devRenderSettings],
  [sectionSettingKeys, devRenderSettings],
]);

/** @type {import("astro").AstroIntegration} */
const demoRoutes = {
  name: "sitenera-demo",
  hooks: {
    "astro:config:setup": ({ command, injectRoute }) => {
      const dev = command === "dev";
      injectRoute({ pattern: "/[...path]", entrypoint: `./src/routes/${dev ? "dev-page" : "static-page"}.astro` });
      injectRoute({ pattern: "/assets/[...file]", entrypoint: `./src/routes/${dev ? "dev-asset" : "static-asset"}.ts` });
      for (const { pattern, entrypoint } of mockRoutes) {
        injectRoute({ pattern, entrypoint: resolve(mocks, entrypoint) });
      }
      if (dev) {
        injectRoute({ pattern: "/_demo", entrypoint: "./src/routes/workbench.astro" });
        injectRoute({ pattern: "/_preview_", entrypoint: "./src/routes/section.astro" });
        injectRoute({ pattern: "/_demo/section", entrypoint: "./src/routes/section.astro" });
      }
    },
    "astro:build:start": () => {
      for (const entry of readdirSync(templates, { withFileTypes: true })) {
        if (!entry.isDirectory() || !existsSync(resolve(templates, entry.name, "setting.ts"))) continue;
        const slots = resolve(templates, entry.name, "slots.astro");
        if (!existsSync(slots)) throw new Error(`Theme template slots is missing: ${slots}`);
      }
    },
    "astro:server:setup": ({ server }) => {
      server.watcher.add(theme.directory);
    },
  },
};

/** @type {import("vite").Plugin} */
const reloadDemoChanges = {
  name: "sitenera-demo-reload",
  apply: "serve",
  enforce: "pre",
  transform(_code, id) {
    const source = devSources.get(id.split("?")[0]);
    if (!source) return null;
    this.addWatchFile(source);
    return { code: readFileSync(source, "utf8"), map: null };
  },
  hotUpdate: {
    order: "post",
    handler({ file, server, timestamp }) {
      if (this.environment.name !== "ssr") return;
      if (file.startsWith(sections + sep) && file.endsWith(".css")) {
        server.hot.send({ type: "full-reload" });
        return;
      }
      const inTemplates = file.startsWith(templates + sep);
      const schemaChanged = (file.startsWith(sections + sep) || inTemplates) && file.endsWith(sep + "setting.ts");
      const templateViewChanged = inTemplates && file.endsWith(sep + "render.astro");
      const mockChanged = file.startsWith(mocks + sep) && file.endsWith(".ts");
      if (!schemaChanged && !mockChanged && !templateViewChanged) return;
      const graph = this.environment.moduleGraph;
      const invalidated = new Set();
      const sources = [file, resolve(import.meta.dirname, "src/catalog.ts"), resolve(import.meta.dirname, "src/section-cases.ts")];
      if (schemaChanged) sources.push(themeCatalog, templateSettings, sectionSettingKeys);
      if (templateViewChanged) sources.push(templateLoader);
      for (const source of sources) {
        for (const module of graph.getModulesByFile(source) ?? []) {
          graph.invalidateModule(module, invalidated, timestamp, true);
        }
      }
      if (isRunnableDevEnvironment(this.environment)) {
        const cache = this.environment.runner.evaluatedModules;
        for (const { id } of invalidated) {
          const module = id && cache.getModuleById(id);
          if (module) cache.invalidateModule(module);
        }
      }
      server.hot.send({ type: "full-reload" });
    },
  },
};

export default defineConfig({
  output: "static",
  base: "/",
  site: process.env.DEMO_SITE,
  publicDir: resolve(theme.directory, "public"),
  outDir: resolve(workspace, "deploy/demo"),
  integrations: [react(), demoRoutes],
  server: { host: "127.0.0.1", port: 4321 },
  session: false,
  vite: {
    plugins: [sliderCaptchaEnglish(), tailwindcss(), devSectionLoader(theme.directory), reloadDemoChanges],
    build: { rolldownOptions: { output: { charset: "ascii", comments: { jsdoc: false } } } },
    define: { __DEMO_MOCKS_DIR__: JSON.stringify(mocks) },
    resolve: { alias: { "@platform": platform, "@theme": theme.directory, "@demo-mocks": mocks } },
    environments: {
      ssr: { resolve: { noExternal: ["@astrojs/react"] } },
      prerender: { resolve: { noExternal: ["@astrojs/react"] } },
    },
    server: {
      fs: { allow: [platform, theme.directory, resolve(workspace, "node_modules")], deny: devPrivateFiles },
      ...(process.platform === "darwin" && theme.directory.startsWith("/Volumes/")
        ? { watch: { usePolling: true, interval: 400 } }
        : {}),
    },
  },
});
