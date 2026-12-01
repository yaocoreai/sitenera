import {
  readAppKey,
  readAppName,
  readFlag,
  readOpsKey,
  readThemeKey,
  readPrefixedEntries,
  readServiceMode,
  readPublicStorageBase,
  readTrimmedString,
} from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { appCapabilities } from "@service/app/capabilities.ts";
import {
  createAppContext,
  type AppContext,
} from "@service/common/app/context.ts";
import { isCryptoPurpose } from "@service/common/crypto/contracts.ts";
import type { ServiceHost } from "@platform/service/host.ts";
import { workersPublication } from "./workers-publication-port.ts";
import { nodeStaticDocumentStore, nodeStaticDocumentWarmer, publishNodeStaticDocument } from "./node-static-document-runtime.ts";
import { retireObsoleteStaticDocument, staticDocumentOrigins, staticDocumentUrls } from "./static-document-release.ts";
import { resolveAllowedOrigins } from "./origins.ts";
import { consentVisitMode } from "./visit-consent.ts";

export { readServiceMode };

const hostAppContexts = new WeakMap<
  Readonly<Record<string, unknown>>,
  Map<string, AppContext>
>();

export function createServiceAppContext(host: ServiceHost): AppContext {
  const devServiceOrigins = import.meta.env?.SITENERA_DEV_SERVICE_ORIGINS;
  const environment = host.deployment === "workers" && typeof devServiceOrigins === "string"
    ? { ...host.environment, SERVICE_ORIGINS: devServiceOrigins }
    : host.environment;
  const appKey = readAppKey(environment);
  const opsKey = readOpsKey(environment);
  const themeKey = readThemeKey(environment);
  const cryptoDomainKeys = readCryptoDomainKeys(environment);
  return createAppContext({
    platform: {
      deployment: host.deployment,
      mode: host.mode,
      environment,
      appName: readAppName(environment),
    },
    configuration: {
      allowedOrigins: resolveAllowedOrigins(environment),
      adminSkipLogin: readFlag(environment.ADMIN_SKIP_LOGIN, "ADMIN_SKIP_LOGIN"),
      ops: isRemoteProxyEnabled(environment),
      trustProxy: readFlag(environment.TRUST_PROXY, "TRUST_PROXY"),
      ...(host.deployment !== "workers" && host.mode === "production" && environment.CMS_STATIC_DOCUMENT_URLS && !isRemoteProxyEnabled(environment) ? {
        staticDocumentUrls: staticDocumentUrls(environment.CMS_STATIC_DOCUMENT_URLS),
        staticDocumentOrigins: staticDocumentOrigins(environment.CMS_STATIC_DOCUMENT_URLS).filter(origin => resolveAllowedOrigins(environment).includes(origin)),
        async retireObsoleteStaticDocument(url, obsolete) {
          const store = nodeStaticDocumentStore(environment.CMS_STATIC_DOCUMENT_DIR);
          if (!store) throw new Error("Node static document storage requires an absolute CMS_STATIC_DOCUMENT_DIR and the Node boot entry");
          await retireObsoleteStaticDocument(store, url, obsolete);
        },
        pageWarmRequests: url => nodeStaticDocumentWarmer(environment, url),
        publishWarmedDocument: (url, version, current, signal, _preparedTranslation, page) => publishNodeStaticDocument(environment, url, version, current, signal, page),
      } : {}),
      ...(host.deployment === "workers" && host.mode === "production" ? {
        archiveHomepageSnapshots: true as const,
        ...(!isRemoteProxyEnabled(environment) ? {
          publishPublicFilesToCache: true as const,
          documentConsentMode: ({ countryCode, isEuCountry, regionCode }) => consentVisitMode(countryCode, isEuCountry, regionCode),
        } : {}),
        ...workersPublication(environment),
      } : {}),
      ...publicStorageBase(host),
    },
    secrets: {
      ...(appKey ? { appKey } : {}),
      ...(opsKey ? { opsKey } : {}),
      ...(themeKey ? { themeKey } : {}),
      ...(cryptoDomainKeys ? { cryptoDomainKeys } : {}),
    },
    ...(host.database === undefined ? {} : { database: host.database }),
    ...(host.databases === undefined ? {} : { databases: host.databases }),
    capabilities: appCapabilities,
  });
}

export function resolveServiceAppContext(host: ServiceHost): AppContext {
  if (host.database !== undefined || host.databases !== undefined) {
    return createServiceAppContext(host);
  }
  const cacheKey = `${host.deployment}:${host.mode}`;
  let byMode = hostAppContexts.get(host.environment);
  if (!byMode) {
    byMode = new Map();
    hostAppContexts.set(host.environment, byMode);
  }
  const existing = byMode.get(cacheKey);
  if (existing) return existing;
  const created = createServiceAppContext(host);
  byMode.set(cacheKey, created);
  return created;
}

const cryptoDomainPrefix = "CRYPTO_DOMAIN_";

function publicStorageBase(host: ServiceHost) {
  const base = readPublicStorageBase(host.environment, host.deployment);
  return base ? { publicStorageBase: base } : {};
}

function readCryptoDomainKeys(environment: Readonly<Record<string, unknown>>) {
  const keys: Record<string, string> = {};
  for (const [name, value] of readPrefixedEntries(environment, cryptoDomainPrefix)) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string" && !value.trim()) continue;
    const token = name.slice(cryptoDomainPrefix.length);
    if (!/^[A-Z][A-Z0-9_]+$/.test(token)) {
      throw new Error(`Invalid crypto domain environment name: ${name}`);
    }
    const secret = readTrimmedString(value, name);
    if (!secret) continue;
    const domain = token.toLowerCase().replaceAll("_", "-");
    if (!isCryptoPurpose(domain)) throw new Error(`Invalid crypto domain: ${domain}`);
    keys[domain] = secret;
  }
  return Object.keys(keys).length > 0 ? keys : undefined;
}
