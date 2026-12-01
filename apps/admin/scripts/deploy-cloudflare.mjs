import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { assertNoDemoArtifacts, checkCloudflareDeployArgs } from "../../../scripts/production-demo-boundary.mjs";

const args = process.argv.slice(2);
checkCloudflareDeployArgs(args);
const admin = resolve(import.meta.dirname, "..");
const root = resolve(admin, "../..");
const assets = resolve(root, "deploy/cloudflare/admin");
assertNoDemoArtifacts(assets);
const child = spawnSync(process.execPath, [
  resolve(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", resolve(admin, "src/features/admin/agent/worker.mjs"),
  "--config", resolve(admin, "wrangler.jsonc"), "--assets", assets, ...args,
], { cwd: admin, stdio: "inherit" });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
