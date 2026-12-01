import { existsSync, readFileSync } from "node:fs";
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { blockEsbuildDemoModules } from "../../../../scripts/production-demo-boundary.mjs";
import { resolveThemeDirectory } from "../../../../packages/platform/environment/theme-directory.mjs";

const root = resolve(import.meta.dirname, "../../../..");
const target = process.argv[2] ?? "standalone";
if (target !== "standalone" && target !== "container") {
  throw new Error("worker bundle target must be standalone or container");
}
const envPath = resolve(root, `.env.${target}`);
const localEnvPath = `${envPath}.local`;
if (existsSync(localEnvPath)) process.loadEnvFile(localEnvPath);
if (existsSync(envPath)) process.loadEnvFile(envPath);
const themeRoot = resolveThemeDirectory(resolve(root, "packages"), process.env.THEME_DIR);
const themeMockMarkers = ["@sitenera/demo", "/platform/demo/", `${themeRoot.name}/mocks`];
if (themeRoot.name !== "theme") themeMockMarkers.push("theme/mocks");
const outfile =
  target === "container"
    ? "deploy/container/sitenera/dist/worker/entry.mjs"
    : "deploy/standalone/sitenera/worker/entry.mjs";

await build({
  absWorkingDir: root,
  entryPoints: ["apps/sitenera/scripts/worker/run.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  plugins: [blockEsbuildDemoModules()],
  alias: {
    "@theme": themeRoot.directory,
    "@platform": resolve(root, "packages/platform"),
    "@service": resolve(root, "packages/service"),
    "@sitenera": resolve(root, "apps/sitenera/src"),
  },
});

const serverBoot =
  target === "container"
    ? "deploy/container/sitenera/dist/server/boot.mjs"
    : "deploy/standalone/sitenera/server/boot.mjs";

await build({
  absWorkingDir: root,
  entryPoints: {
    boot: "apps/sitenera/src/service/node-server.ts",
    "static-documents": "apps/sitenera/scripts/cache/node-static-documents.ts",
  },
  outdir: dirname(serverBoot),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  plugins: [blockEsbuildDemoModules()],
  alias: {
    "@theme": themeRoot.directory,
    "@platform": resolve(root, "packages/platform"),
    "@service": resolve(root, "packages/service"),
    "@sitenera": resolve(root, "apps/sitenera/src"),
  },
  external: ["./entry.mjs"],
});

for (const file of [outfile, serverBoot, resolve(root, dirname(serverBoot), "static-documents.mjs")]) {
  const bundled = readFileSync(resolve(root, file), "utf8");
  if (themeMockMarkers.some((marker) => bundled.includes(marker))) {
    throw new Error(`Theme mocks were bundled: ${file}`);
  }
}
