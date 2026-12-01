import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const cloudflareProfileDigestFile = ".wrangler-profile-sha256";

export function cloudflareProfileDigest(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function cloudflareLocalStatePath(root: string) {
  return resolve(root, ".wrangler/state");
}

export function configureLocalCloudflareRuntime(root: string) {
  const registry = process.env.WRANGLER_REGISTRY_PATH ?? process.env.MINIFLARE_REGISTRY_PATH ?? resolve(root, ".wrangler/registry");
  process.env.WRANGLER_REGISTRY_PATH ??= registry;
  process.env.MINIFLARE_REGISTRY_PATH ??= registry;
  process.env.WRANGLER_LOG_PATH ??= resolve(root, ".wrangler/logs");
  if (process.platform === "darwin") {
    process.env.CHOKIDAR_USEPOLLING ??= "1";
    process.env.CHOKIDAR_INTERVAL ??= "1000";
  }
}

export function cloudflareConfigPath(root: string, { requirePrivate = false } = {}) {
  const local = resolve(root, "wrangler.local.jsonc");
  if (existsSync(local)) return local;
  if (requirePrivate) throw new Error("Configure wrangler.local.jsonc with the target Cloudflare bindings");
  return resolve(root, "wrangler.jsonc");
}
