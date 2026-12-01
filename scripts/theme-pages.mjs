import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [action, theme, project, branch, ...extra] = process.argv.slice(2);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
if (
  !slug.test(theme ?? "") ||
  (action === "build" && project !== undefined) ||
  (action === "deploy" && (!slug.test(project ?? "") || !branch || branch.startsWith("-"))) ||
  !["build", "deploy"].includes(action) ||
  extra.length
) {
  console.error("Usage: npm run build:pages -- <theme> or npm run deploy:pages -- <theme> <pages-project> <branch>");
  process.exit(1);
}

const repository = resolve(import.meta.dirname, "..");
const themeRoot = join(repository, "packages", theme);
const output = join(themeRoot, "dist");
const astro = join(repository, "node_modules", "astro", "bin", "astro.mjs");
const wrangler = join(repository, "node_modules", "wrangler", "bin", "wrangler.js");

function run(command, args, options) {
  const result = spawnSync(process.execPath, [command, ...args], { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

if (!existsSync(join(themeRoot, "astro.config.mjs"))) {
  throw new Error(`Expected a standalone Astro theme at ${themeRoot}`);
}

const env = { ...process.env };
if (project) env.SITENERA_SITE_URL ||= `https://${project}.pages.dev`;
run(astro, ["build", "--root", themeRoot, "--outDir", output], { cwd: themeRoot, env });

const index = join(output, "index.html");
if (!existsSync(index) || !statSync(index).isFile() ||
    ["_worker.js", "functions", "_routes.json"].some(name => existsSync(join(output, name)))) {
  throw new Error(`Expected static Pages assets with index.html in ${output}`);
}

const verifier = join(themeRoot, "verify.mjs");
if (existsSync(verifier)) run(verifier, [output], { cwd: themeRoot, env });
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
