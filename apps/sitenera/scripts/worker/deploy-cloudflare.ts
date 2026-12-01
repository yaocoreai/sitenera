import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { cloudflareConfigPath, cloudflareProfileDigest, cloudflareProfileDigestFile, verifyCloudflareDeployOrigin, verifyCloudflarePublicationBindings, verifyWorkersStaticCacheProfile } from "../maintenance/cloudflare.ts";
import { readAppName, readFlag, readPublicStorageBase, readServiceOrigins } from "@platform/environment/read.ts";
import { scopedAnalyticsVisitorCookieBinding } from "@platform/http/analytics-visitor-cookie.ts";
import { workersStaticCacheConsentBinding } from "../../src/service/workers-static-cache.ts";
import { assertNoDemoArtifacts, checkCloudflareDeployArgs } from "../../../../scripts/production-demo-boundary.mjs";

const deployArgs = process.argv.slice(2);
checkCloudflareDeployArgs(deployArgs);
const dryRun = deployArgs.includes("--dry-run");
const origins = readServiceOrigins(process.env);
verifyCloudflareDeployOrigin(process.env.CLOUDFLARE_DEPLOY_ORIGIN, origins, dryRun);
const root = resolve(import.meta.dirname, "../../../..");
const profile = realpathSync(cloudflareConfigPath(root, { requirePrivate: true }));
const built = resolve(root, "deploy/cloudflare/sitenera");
assertNoDemoArtifacts(built);

if (!origins.length) throw new Error("SERVICE_ORIGINS is required for the public Worker");
const publicHost = new URL(origins[0]!).hostname.replace(/\.$/, "");
if (publicHost === "localhost" || publicHost.endsWith(".localhost") || /^127(?:\.\d+){3}$/.test(publicHost) || publicHost === "[::1]") {
  throw new Error("Set the first SERVICE_ORIGINS entry to the deployed public site origin");
}
const builtConfigPath = resolve(built, "server/wrangler.json");
const builtConfig = JSON.parse(readFileSync(builtConfigPath, "utf8"));
const builtDigestPath = resolve(built, "server", cloudflareProfileDigestFile);
if (typeof builtConfig.userConfigPath !== "string" || !existsSync(builtConfig.userConfigPath)
  || realpathSync(builtConfig.userConfigPath) !== profile || builtConfig.targetEnvironment !== "cloudflare"
  || !existsSync(builtDigestPath) || readFileSync(builtDigestPath, "utf8") !== cloudflareProfileDigest(profile)) {
  throw new Error("Rebuild the public Worker with the current wrangler.local.jsonc before deploying");
}
const storageOrigin = readPublicStorageBase(process.env, "workers");
const variables: Record<string, string> = {
  APP_NAME: readAppName(process.env),
  NODE_ENV: "production",
  ADMIN_SKIP_LOGIN: String(readFlag(process.env.ADMIN_SKIP_LOGIN, "ADMIN_SKIP_LOGIN")),
  SERVICE_ORIGINS: origins.join(","),
  ...(storageOrigin ? { STORAGE_ORIGIN: storageOrigin } : {}),
  ...Object.fromEntries(["S3_ENDPOINT", "S3_PUBLIC_ENDPOINT", "S3_BUCKET", "S3_REGION", "S3_FORCE_PATH_STYLE", "TELEMETRY_ACCOUNT_ID",
    "CLOUDFLARE_CACHE_ZONE_IDS", "CLOUDFLARE_DOCUMENT_EDGE_HOSTS", "CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS", "CLOUDFLARE_STATIC_DOCUMENT_URLS",
    "CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS",
    "CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS", "CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN", "CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING",
    "CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI", "CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS", "CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS", "CLOUDFLARE_STATIC_DOCUMENT_CAMPAIGN_URLS",
    "CLOUDFLARE_STATIC_WORKERS_CACHE_CAMPAIGN_URLS",
    "CLOUDFLARE_STATIC_WORKERS_CACHE_TTL_SECONDS", "CLOUDFLARE_STATIC_WORKERS_CACHE_COORDINATED_PURGE",
    "CLOUDFLARE_STATIC_PENDING_POINTER_SAMPLE_RATE", "CLOUDFLARE_STATIC_ROUTE_SAMPLE_RATE", scopedAnalyticsVisitorCookieBinding, workersStaticCacheConsentBinding].flatMap(key =>
    process.env[key] ? [[key, process.env[key]!]] : [])),
};
const environment = { ...builtConfig.vars, ...variables };
if (process.env.CLOUDFLARE_DOCUMENT_VERSION_EPOCH !== undefined &&
    process.env.CLOUDFLARE_DOCUMENT_VERSION_EPOCH !== environment.CLOUDFLARE_DOCUMENT_VERSION_EPOCH) {
  throw new Error("Configure CLOUDFLARE_DOCUMENT_VERSION_EPOCH in Wrangler vars so maintenance and the Worker use the same epoch");
}
verifyCloudflarePublicationBindings(builtConfig, environment);
verifyWorkersStaticCacheProfile(builtConfig, environment, deployArgs);
const themeAssets = resolve(built, "server/theme-assets.json");
if (existsSync(themeAssets) && !dryRun) {
  const { origin, marker, revision } = JSON.parse(readFileSync(themeAssets, "utf8"));
  const response = await fetch(new URL(marker, origin), { redirect: "error", signal: AbortSignal.timeout(10_000) })
    .catch(() => undefined);
  const published = response?.ok && await response.json().catch(() => undefined);
  if (!published || published.revision !== revision || response?.headers.get("access-control-allow-origin") !== "*") {
    throw new Error(`Publish the matching theme assets on ${origin} before deploying the public Worker`);
  }
}
const args = Object.entries(variables).flatMap(([key, value]) => ["--var", `${key}:${value}`]);
const deployEnvironment = { ...process.env };
delete deployEnvironment.CLOUDFLARE_ENV;
const result = spawnSync(process.execPath, [
  resolve(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", resolve(built, "server/entry.mjs"),
  "--config", builtConfigPath, "--assets", resolve(built, "client"),
  ...args, ...(deployArgs.includes("--keep-vars") ? [] : ["--keep-vars"]), ...deployArgs,
], { cwd: root, stdio: "inherit", env: deployEnvironment });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
