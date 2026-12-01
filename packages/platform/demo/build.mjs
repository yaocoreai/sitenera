import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkStaticLinks } from "./static-links.mjs";
import { resolveMockMedia } from "./media-files.mjs";
import { resolveDemoThemeDirectory } from "./theme-directory.mjs";
import { demoArtifactMarker } from "../../../scripts/production-demo-boundary.mjs";

const root = import.meta.dirname;
const workspace = resolve(root, "../../..");
const deploy = join(workspace, "deploy");
const astro = join(workspace, "node_modules/.bin/astro");
const themeOutput = process.argv[2] === "--theme-output";
const args = process.argv.slice(themeOutput ? 3 : 2);
if (args.some(arg => /^--(?:outDir|root)(?:=|$)/.test(arg))) {
  throw new Error("The demo project and output directory are fixed.");
}

if (args.some(arg => arg === "--help" || arg === "-h")) {
  const child = spawnSync(process.execPath, [astro, "build", ...args], { stdio: "inherit" });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} else {
  const theme = resolveDemoThemeDirectory(join(workspace, "packages"), process.env.THEME_DIR);
  const destination = themeOutput ? join(deploy, "theme-mocks", theme.name) : join(deploy, "demo");
  const lock = themeOutput ? `${destination}.lock` : join(deploy, ".demo-publish");
  mkdirSync(dirname(destination), { recursive: true });
  const stage = mkdtempSync(join(deploy, ".demo-build-"));
  const site = join(stage, "site");
  const previous = join(stage, "previous");
  try {
    const child = spawnSync(process.execPath, [astro, "build", "--root", root, ...args, "--outDir", site], { stdio: "inherit" });
    if (child.error) throw child.error;
    if (child.status !== 0) {
      process.exitCode = child.status ?? 1;
    } else {
      const mocksDirectory = join(theme.directory, "mocks");
      const issues = checkStaticLinks(site, process.env.DEMO_SITE || "https://preview.invalid", pathname => {
        const media = resolveMockMedia(mocksDirectory, pathname);
        if (!media) return undefined;
        const output = join(site, "assets", media.name);
        mkdirSync(dirname(output), { recursive: true });
        copyFileSync(media.file, output);
        return `/assets/${media.name}`;
      });
      if (issues.length) throw new Error(issues.join("\n"));
      for (const entry of readdirSync(site, { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".html")) {
          appendFileSync(join(entry.parentPath, entry.name), `\n${demoArtifactMarker}\n`);
        }
      }
      const verifier = join(theme.directory, "verify.mjs");
      if (themeOutput && existsSync(verifier)) {
        const verification = spawnSync(process.execPath, [verifier, site], { cwd: theme.directory, stdio: "inherit" });
        if (verification.error) throw verification.error;
        if (verification.status !== 0) throw new Error(`Verification failed for ${theme.name}`);
      }
      mkdirSync(lock);
      try {
        if (existsSync(destination)) renameSync(destination, previous);
        try {
          renameSync(site, destination);
        } catch (error) {
          if (existsSync(previous)) renameSync(previous, destination);
          throw error;
        }
        rmSync(previous, { recursive: true, force: true });
        console.log(`Published demo to ${destination}`);
      } finally {
        rmSync(lock, { recursive: true });
      }
    }
  } finally {
    if (!existsSync(previous)) rmSync(stage, { recursive: true, force: true });
  }
}
