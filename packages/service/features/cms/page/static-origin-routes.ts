import type { Cache, Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { log } from "@platform/log/index.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ServiceConfiguration } from "../../../common/app/context.ts";
import { cmsConfigFrom, cmsSiteConfigKey, cmsSiteDomainsConfigKey, cmsSiteOwnerId, commitConfigPlans } from "../site/document.ts";
import { pageHtmlWarmAddress, siteHtmlPublicationBatchSize } from "./html-warm.ts";
import { publicFilesVersionKey } from "./published-files.ts";
import { advancePagePathGenerations, pageTargetDocumentKeys, publicPageWarmTargets, readLandingPathConfiguration } from "./service.ts";

const key = "cms.site.static-origin-routes";
const inventoryTtl = 5_000;
const routeAuditInterval = 300_000;
const knownRoutes = new WeakMap<Cache, { expiresAt: number; addresses: Promise<ReadonlySet<string>> }>();
type RouteState = { addresses: string[]; origins: string[]; fingerprint: string; auditedAt: number; inventoryVersion: number; pending: boolean };

export function automaticStaticOrigins(configuration: Pick<ServiceConfiguration, "allowedOrigins" | "staticDocumentOrigins">) {
  return (configuration.staticDocumentOrigins ?? []).filter(origin => configuration.allowedOrigins.includes(origin));
}

function routeAddresses(value: unknown) {
  if (value && typeof value === "object" && "addresses" in value) value = value.addresses;
  return Array.isArray(value) ? value.filter((address): address is string => typeof address === "string") : [];
}

function routeState(value: unknown): RouteState | undefined {
  if (!value || typeof value !== "object" || !("addresses" in value) || !("origins" in value) || !("fingerprint" in value) ||
      !("auditedAt" in value) || !("inventoryVersion" in value) || !("pending" in value)) return;
  const { addresses, origins, fingerprint, auditedAt, inventoryVersion, pending } = value;
  if (Array.isArray(addresses) && addresses.every(address => typeof address === "string") &&
      Array.isArray(origins) && origins.every(origin => typeof origin === "string") && typeof fingerprint === "string" &&
      typeof auditedAt === "number" && typeof inventoryVersion === "number" && typeof pending === "boolean") {
    return { addresses, origins, fingerprint, auditedAt, inventoryVersion, pending };
  }
}

async function routeFingerprint(database: Database, origins: readonly string[], configuration: ServiceConfiguration) {
  const db = orm(database);
  const rows = await database.batch([
    db.table("config_records").select("key", "version").whereIn("key", [cmsSiteConfigKey, cmsSiteDomainsConfigKey, publicFilesVersionKey])
      .whereNull("deleted_at").orderBy("key").statement(),
    db.table("cms_modules").select("id", "revision", "entry_epoch").orderBy("id").statement(),
    db.table("cms_files").select("domain_id", "path").orderBy("id").statement(),
    db.table("cms_route_redirects").select("host", "from_path", "to_path").where("status", "active").orderBy("id").statement(),
  ]);
  if (rows.length !== 4 || rows.some(row => !row.success)) throw new Error("Static route versions could not be read");
  const value = [origins, [...(configuration.staticDocumentUrls ?? [])].sort(), [...configuration.allowedOrigins].sort(), rows.map(row => row.results ?? [])];
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}

async function mirrorInventory(configuration: ServiceConfiguration, version: number, origins: readonly string[], addresses: readonly string[]) {
  try {
    await configuration.publishStaticOriginInventory?.(version, origins, addresses);
  } catch (error) {
    log.warn({ module: "cms", feature: "page-html-publication", message: "Static origin inventory will retry", error });
  }
}

export async function readStaticOriginRoutes(database: Database, configuration: ServiceConfiguration) {
  const origins = automaticStaticOrigins(configuration);
  if (!origins.length) return [];
  return routeAddresses((await cmsConfigFrom(database).get(key))?.value).filter(address => {
    const url = pageHtmlWarmAddress(address, origins);
    return url?.href === address;
  });
}

export async function admitsStaticOriginRoute(database: Database, cache: Cache, configuration: ServiceConfiguration, address: string) {
  const memo = knownRoutes.get(cache);
  if (memo && memo.expiresAt > Date.now() && (await memo.addresses).has(address)) return true;
  const addresses = readStaticOriginRoutes(database, configuration).then(routes => new Set(routes));
  const fresh = { expiresAt: Date.now() + inventoryTtl, addresses };
  knownRoutes.set(cache, fresh);
  try {
    return (await addresses).has(address);
  } catch (error) {
    if (knownRoutes.get(cache) === fresh) knownRoutes.delete(cache);
    throw error;
  }
}

export async function reconcileStaticOriginRoutes(database: Database, cache: Cache, configuration: ServiceConfiguration) {
  const origins = automaticStaticOrigins(configuration).sort();
  const retire = configuration.retireObsoleteStaticDocument;
  if (!origins.length || !retire) return { addresses: [], changed: false, inventoryVersion: undefined };
  const config = cmsConfigFrom(database);
  const [previous, fingerprint] = await Promise.all([config.get(key), routeFingerprint(database, origins, configuration)]);
  const previousState = routeState(previous?.value);
  const currentTime = Date.now();
  if (previousState && !previousState.pending && previousState.fingerprint === fingerprint &&
      currentTime >= previousState.auditedAt && currentTime - previousState.auditedAt < routeAuditInterval) {
    await mirrorInventory(configuration, previousState.inventoryVersion, origins, previousState.addresses);
    return { addresses: previousState.addresses, changed: false, inventoryVersion: previousState.inventoryVersion };
  }
  const targets = await publicPageWarmTargets(database, origins.map(origin => new URL(origin).hostname), { excludeOverrides: true });
  if (await routeFingerprint(database, origins, configuration) !== fingerprint) throw new Error("Static routes changed during discovery");
  const addresses = [...new Set(targets.flatMap(target => pageHtmlWarmAddress(target.url, origins) ? [target.url] : []))].sort();
  const prior = routeAddresses(previous?.value);
  const current = new Set(addresses);
  const explicit = new Set(configuration.staticDocumentUrls);
  const removed = prior.filter(address => !current.has(address) && !explicit.has(address));
  for (const address of removed.slice(0, siteHtmlPublicationBatchSize)) {
    const url = pageHtmlWarmAddress(address, configuration.allowedOrigins);
    if (!url) continue;
    const obsolete = async () => {
      const route = await readLandingPathConfiguration(database, cmsSiteOwnerId, url.hostname, url.pathname);
      return !origins.includes(url.origin) || route.status !== "page";
    };
    if (await obsolete()) {
      await advancePagePathGenerations(cache, pageTargetDocumentKeys([{ url: url.href }]));
      await retire(url, obsolete);
    }
  }
  const remaining = removed.slice(siteHtmlPublicationBatchSize);
  const known = [...addresses, ...remaining].sort();
  const sameOrigins = previousState?.origins.length === origins.length && previousState.origins.every((origin, index) => origin === origins[index]);
  const changed = !sameOrigins || prior.length !== known.length || prior.some((address, index) => address !== known[index]);
  const version = previousState?.inventoryVersion ?? previous?.version ?? 0;
  const inventoryVersion = changed ? Math.max(version, previous?.version ?? 0) + 1 : version;
  const value: RouteState = { addresses: known, origins, fingerprint, auditedAt: Date.now(), inventoryVersion, pending: remaining.length > 0 };
  const plan = await config.prepareSet(key, { value, visibility: "private" }, "admin", previous?.version ?? 0);
  await commitConfigPlans(database, [plan]);
  if (changed) knownRoutes.delete(cache);
  await mirrorInventory(configuration, inventoryVersion, origins, known);
  return { addresses, changed, inventoryVersion };
}
