import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentEdgeCacheOrigin } from "@platform/theme/document-edge-cache.ts";
import { scopedAnalyticsVisitorCookieBinding } from "@platform/http/analytics-visitor-cookie.ts";
import { documentVersionEpoch } from "@platform/cache/document-versions.ts";
import { workersStaticCacheConsentBinding } from "../../src/service/workers-static-cache.ts";
import { matchesStaticDocumentAddress, staticDocumentOrigins, staticDocumentUrls } from "@platform/theme/static-document-address.ts";
import { jsoncHasProperty, stripJsoncComments } from "../jsonc.ts";
import { cloudflareConfigPath, cloudflareLocalStatePath, configureLocalCloudflareRuntime } from "./cloudflare-config.ts";
import type { MaintenancePlace } from "./plan.ts";

export { cloudflareConfigPath, cloudflareLocalStatePath, cloudflareProfileDigest, cloudflareProfileDigestFile, configureLocalCloudflareRuntime } from "./cloudflare-config.ts";

export function verifyCloudflareDeployOrigin(expected: string | undefined, origins: readonly string[], dryRun: boolean) {
  if (dryRun && expected === undefined) return;
  const target = expected && URL.parse(expected);
  if (!target || target.protocol !== "https:" || target.origin !== expected) {
    throw new Error("Set CLOUDFLARE_DEPLOY_ORIGIN to the exact public HTTPS origin verified in Cloudflare");
  }
  if (origins[0] !== expected) {
    throw new Error(`CLOUDFLARE_DEPLOY_ORIGIN is ${expected}, but the first SERVICE_ORIGINS entry is ${origins[0] ?? "missing"}`);
  }
}

export function verifyCloudflarePublicationBindings(config: Readonly<{
  durable_objects?: { bindings?: readonly { name?: string; class_name?: string }[] };
}>, environment: Readonly<Record<string, unknown>>) {
  const bindings = config.durable_objects?.bindings ?? [];
  const required = [["TRANSLATION_PUBLICATION", "TranslationPublicationDurableObject"]];
  if (documentVersionEpoch(environment.CLOUDFLARE_DOCUMENT_VERSION_EPOCH)) {
    required.push(["DOCUMENT_VERSION_PUBLICATION", "DocumentVersionPublicationDurableObject"]);
  }
  if (typeof environment.CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS === "string" && environment.CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS.trim()) {
    required.push(["DOCUMENT_ARCHIVE", "DocumentArchiveDurableObject"]);
  }
  for (const [name, className] of required) {
    if (!bindings.some(binding => binding.name === name && binding.class_name === className)) {
      throw new Error(`The Wrangler profile requires the ${name} binding for ${className}`);
    }
  }
}

export function verifyWorkersStaticCacheProfile(config: Readonly<{
  cache?: { enabled?: boolean; cross_version_cache?: boolean };
  exports?: { default?: { cache?: { enabled?: boolean } } };
  routes?: readonly unknown[];
  workers_dev?: boolean;
  preview_urls?: boolean;
  r2_buckets?: readonly { binding?: string }[];
}>, environment: Readonly<Record<string, unknown>>, deployArgs: readonly string[]) {
  const origin = environment.CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN;
  if (environment.CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING === "true" && origin === undefined) {
    throw new Error("Returning visitor Workers Caching requires CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN");
  }
  if (environment[scopedAnalyticsVisitorCookieBinding] === "true" && origin === undefined) {
    throw new Error("Scoped visitor cookies require CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN");
  }
  if (environment[workersStaticCacheConsentBinding] === "true" && origin === undefined) {
    throw new Error("Consent cookie caching requires CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN");
  }
  if (origin === undefined && config.cache?.enabled !== true) return;
  const url = typeof origin === "string" ? URL.parse(origin) : null;
  if (url?.protocol !== "https:" || origin !== url.origin || config.cache?.enabled !== true ||
      config.cache.cross_version_cache === true || config.exports?.default?.cache?.enabled === false) {
    throw new Error("The static Workers Cache pilot requires one HTTPS origin and version-scoped Workers Caching");
  }
  const route = config.routes?.[0] as { pattern?: unknown; custom_domain?: unknown } | undefined;
  if (config.routes?.length !== 1 || route?.pattern !== url.hostname || route.custom_domain !== true ||
      config.workers_dev !== false || config.preview_urls !== false) {
    throw new Error("The static Workers Cache pilot must bind exactly one matching custom domain and disable public preview URLs");
  }
  if (deployArgs.some(arg => /^(?:--(?:route|routes|name|env|config|var|vars|workers-dev|preview-urls)|-[ce])(?:=|$)/.test(arg))) {
    throw new Error("Configure routing and bindings for the static Workers Cache pilot in its Wrangler profile");
  }
  if (!config.r2_buckets?.some(bucket => bucket.binding === "STORAGE") || !documentEdgeCacheOrigin({ env: environment }, url.origin)) {
    throw new Error("The static Workers Cache pilot requires a STORAGE R2 binding and CLOUDFLARE_DOCUMENT_EDGE_HOSTS for its hostname");
  }
  const staticUrls = environment.CLOUDFLARE_STATIC_DOCUMENT_URLS;
  const browserConsentUrls = environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS;
  const sharedOrigin = staticDocumentOrigins(staticUrls).includes(url.origin) && staticDocumentOrigins(browserConsentUrls).includes(url.origin);
  const sharedAddress = [...staticDocumentUrls(staticUrls), ...staticDocumentUrls(browserConsentUrls)].some(address =>
    new URL(address).origin === url.origin && matchesStaticDocumentAddress(staticUrls, address) && matchesStaticDocumentAddress(browserConsentUrls, address));
  if (!sharedOrigin && !sharedAddress) {
    throw new Error("Configure a shared public document address on the Workers Cache origin in both CLOUDFLARE_STATIC_DOCUMENT_URLS and CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS");
  }
}

export async function readCloudflareDevServiceOrigins(root: string) {
  configureLocalCloudflareRuntime(root);
  const { unstable_getVarsForDev } = await import("wrangler");
  const { SERVICE_ORIGINS: origins } = unstable_getVarsForDev(
    cloudflareConfigPath(root), undefined, {}, "cloudflare", true,
  );
  return origins?.type === "secret_text" ? origins.value : undefined;
}

export function cloudflareProxyOptions(place: MaintenancePlace) {
  return {
    environment: "cloudflare" as const,
    ...(place === "local" ? { remoteBindings: false as const } : {}),
  };
}

export async function openCloudflareProxy(root: string, place: MaintenancePlace) {
  if (place === "local") configureLocalCloudflareRuntime(root);
  const wrangler = (await import("wrangler")) as {
    getPlatformProxy(options: {
      configPath: string;
      environment?: string;
      remoteBindings?: boolean;
      persist?: { path: string };
    }): Promise<{
      env: Readonly<Record<string, unknown>>;
      dispose(): Promise<void>;
    }>;
  };
  if (place !== "direct") {
    return wrangler.getPlatformProxy({
      configPath: cloudflareConfigPath(root),
      ...cloudflareProxyOptions(place),
      ...(place === "local" ? { persist: { path: join(cloudflareLocalStatePath(root), "v3") } } : {}),
    });
  }
  const config = cloudflareDirectConfig(await readCloudflareConfig(root, { requirePrivate: true }));
  const selected = config.env as { cloudflare: Record<string, unknown> };
  const bindings = Object.fromEntries(
    ["d1_databases", "kv_namespaces", "r2_buckets"].map(key => [key, selected.cloudflare[key]]),
  );
  const directory = await mkdtemp(join(tmpdir(), "sitenera-wrangler-direct-"));
  const temporary = join(directory, "wrangler.json");
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    await writeFile(temporary, JSON.stringify({
      name: selected.cloudflare.name ?? config.name,
      account_id: selected.cloudflare.account_id ?? config.account_id,
      compatibility_date: selected.cloudflare.compatibility_date ?? config.compatibility_date,
      ...bindings,
    }), { mode: 0o600, flag: "wx" });
    const proxy = await wrangler.getPlatformProxy({ configPath: temporary });
    const vars = selected.cloudflare.vars as Record<string, unknown> | undefined;
    const epoch = vars?.CLOUDFLARE_DOCUMENT_VERSION_EPOCH;
    return { ...proxy, env: epoch === undefined ? proxy.env : { ...proxy.env, CLOUDFLARE_DOCUMENT_VERSION_EPOCH: epoch },
      async dispose() { try { await proxy.dispose(); } finally { await cleanup(); } } };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function cloudflareDirectConfig(source: string): Record<string, unknown> {
  const config = JSON.parse(stripJsoncComments(source)) as { env?: { cloudflare?: Record<string, unknown> }; [key: string]: unknown };
  const environment = config.env?.cloudflare;
  if (!environment || typeof environment !== "object") throw new Error("Cloudflare environment is not configured");
  for (const key of ["d1_databases", "kv_namespaces", "r2_buckets"]) {
    if (Array.isArray(environment[key])) environment[key] = environment[key].map((binding: Record<string, unknown>) => ({ ...binding, remote: true }));
  }
  return config;
}

export async function readCloudflareConfig(root: string, options?: { requirePrivate?: boolean }) {
  return readFile(cloudflareConfigPath(root, options), "utf8");
}

export function hasD1Databases(config: string) {
  return jsoncHasProperty(config, "d1_databases");
}

export function hasR2Buckets(config: string) {
  return jsoncHasProperty(config, "r2_buckets");
}

export async function withCloudflareApiToken<T>(
  token: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env.CLOUDFLARE_API_TOKEN;
  if (token) process.env.CLOUDFLARE_API_TOKEN = token;
  else delete process.env.CLOUDFLARE_API_TOKEN;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = previous;
  }
}
