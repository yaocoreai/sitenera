import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [action, ...input] = process.argv.slice(2);
const explicitMock = input[0] === "--mock";
const target = explicitMock ? input.slice(1) : input;
const previewDefault = action === "preview" && (target.length === 0 || target[0] === "--port");
const [theme, project, branch, ...extra] = previewDefault ? ["theme-sitenera", ...target] : target;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
if (
  !slug.test(theme ?? "") ||
  (action === "build" && project !== undefined) ||
  (action === "preview" && project !== undefined && (project !== "--port" || !/^\d+$/.test(branch ?? ""))) ||
  (action === "deploy" && (!slug.test(project ?? "") || !branch || branch.startsWith("-"))) ||
  !["build", "deploy", "preview"].includes(action) ||
  extra.length
) {
  console.error("Usage: npm run build:pages -- [--mock] <theme>, npm run preview:pages -- [--mock] [<theme>] [--port <port>], or npm run deploy:pages -- [--mock] <theme> <pages-project> <branch>");
  process.exit(1);
}

const repository = resolve(import.meta.dirname, "..");
const themeRoot = join(repository, "packages", theme);
const config = join(themeRoot, "astro.config.mjs");
const mock = explicitMock || (!existsSync(config) && existsSync(join(themeRoot, "manifest.ts")));
const output = mock ? join(repository, "deploy", "theme-mocks", theme) : join(themeRoot, "dist");
const demoRoot = join(repository, "packages", "platform", "demo");
const astro = join(repository, "node_modules", "astro", "bin", "astro.mjs");
const wrangler = join(repository, "node_modules", "wrangler", "bin", "wrangler.js");

function run(command, args, options) {
  const result = spawnSync(process.execPath, [command, ...args], { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

const env = { ...process.env };
if (mock) env.THEME_DIR = theme;
const index = join(output, "index.html");
if (action === "preview") {
  if (!existsSync(index)) throw new Error(`Build ${theme} before previewing ${output}`);
  run(astro, ["preview", "--root", mock ? demoRoot : themeRoot, "--outDir", output, "--port", branch ?? "4388", "--ignore-lock"], {
    cwd: repository,
    env,
  });
  process.exit(0);
}

if (mock) {
  const origin = env.DEMO_SITE || env.SITENERA_SITE_URL || (project ? `https://${project}.pages.dev` : undefined);
  if (origin) env.DEMO_SITE = origin;
  else delete env.DEMO_SITE;
  run(join(demoRoot, "build.mjs"), ["--theme-output"], { cwd: repository, env });
} else {
  if (!existsSync(config)) {
    throw new Error(`Expected a standalone Astro configuration or a theme manifest at ${themeRoot}`);
  }
  if (project) env.SITENERA_SITE_URL ||= `https://${project}.pages.dev`;
  run(astro, ["build", "--root", themeRoot, "--outDir", output], { cwd: themeRoot, env });
}

if (!existsSync(index) || !statSync(index).isFile() ||
    ["_worker.js", "functions", "_routes.json"].some(name => existsSync(join(output, name)))) {
  throw new Error(`Expected static Pages assets with index.html in ${output}`);
}

const verifier = join(themeRoot, "verify.mjs");
if (!mock && existsSync(verifier)) run(verifier, [output], { cwd: themeRoot, env });
console.log(`Built static assets in ${output}`);

if (action === "deploy") {
  const deployCwd = mkdtempSync(join(tmpdir(), "sitenera-pages-"));
  try {
    // Isolate Pages Direct Upload from the repository's Worker configuration.
    run(wrangler, ["pages", "deploy", output, "--project-name", project, "--branch", branch, "--force"], {
      cwd: deployCwd,
      env: { ...env, WRANGLER_LOG_PATH: env.WRANGLER_LOG_PATH || join(deployCwd, "wrangler.log") },
    });
  } finally {
    rmSync(deployCwd, { recursive: true, force: true });
  }
}
