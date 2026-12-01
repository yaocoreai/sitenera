import {
  bindGeoRequest,
  copyRequestGeo,
  forgetRequestGeo,
  rememberRequestGeo as rememberRequestGeoValue,
  rememberedRequestGeo as rememberedRequestGeoValue,
} from "@platform/geo/request.ts";
import type { RequestContext } from "../route/controller.ts";
import { createLazyResource } from "../capability/index.ts";
import { connectionIpHeader } from "./connection.ts";
import {
  createNoopGeo,
  isIpAddress,
  type Geo,
  type GeoDescriptor,
  type GeoLookupResult,
} from "@platform/geo/geo.ts";

export { bindGeoRequest, copyRequestGeo };

export type GeoSource = "cloudflare" | "geoip" | "headers" | "none";
export type GeoCapabilityLevel = "full" | "basic" | "none";

export type RequestGeo = Readonly<{
  source: GeoSource;
  capabilityLevel: GeoCapabilityLevel;
  ipAddress?: string;
  countryCode?: string;
  regionCode?: string;
  regionName?: string;
  city?: string;
  continentCode?: string;
  postalCode?: string;
  latitude?: number;
  longitude?: number;
  timezone?: string;
  asn?: number;
  asOrganization?: string;
  metroCode?: string;
  isEuCountry?: boolean;
  edgeColo?: string;
}>;

export type ResolveGeoOptions = Readonly<{
  ipAddress?: string;
  trustProxy?: boolean;
  trustedClientIpHeaders?: readonly string[];
  geo?: Geo | (() => Geo | Promise<Geo>);
}>;

export type GeoService = Readonly<{
  describe(): Promise<GeoDescriptor>;
  lookupIp(ipAddress: string): Promise<GeoLookupResult | undefined>;
  resolve(
    reqCtx: RequestContext<any>,
    options?: ResolveGeoOptions,
  ): Promise<RequestGeo>;
}>;

function rememberRequestGeo(reqCtx: RequestContext<any>, pending: Promise<RequestGeo>) {
  rememberRequestGeoValue(reqCtx, pending);
}

function rememberedRequestGeo(reqCtx: RequestContext<any>): Promise<RequestGeo> | undefined {
  return rememberedRequestGeoValue(reqCtx) as Promise<RequestGeo> | undefined;
}

export function createGeoService(
  dependencies?: Readonly<{
    geo?: Geo | (() => Geo | Promise<Geo>);
    shouldLookupIp?: (ip: string) => boolean;
  }>,
): GeoService {
  const configuredGeo = dependencies?.geo === undefined ? undefined : createLazyResource("GeoIP provider", dependencies.geo);

  return Object.freeze({
    async describe(): Promise<GeoDescriptor> {
      const geo = (await configuredGeo?.()) ?? createNoopGeo();
      return geo.describe();
    },

    async lookupIp(ipAddress: string): Promise<GeoLookupResult | undefined> {
      const normalizedIp = normalizeIpAddress(ipAddress);
      if (!normalizedIp || dependencies?.shouldLookupIp?.(normalizedIp) === false) return undefined;
      const geo = await configuredGeo?.();
      if (!geo) return undefined;
      return geo.lookupIp(normalizedIp);
    },

    async resolve(
      reqCtx: RequestContext<any>,
      options?: ResolveGeoOptions,
    ): Promise<RequestGeo> {
      if (!options) {
        const remembered = rememberedRequestGeo(reqCtx);
        if (remembered) return remembered;
      }
      const provider = options?.geo ?? configuredGeo;
      const shouldLookupIp = options?.geo === undefined ? dependencies?.shouldLookupIp : undefined;
      const pending = computeRequestGeo(reqCtx, provider === undefined ? options : { ...options, geo: provider }, shouldLookupIp).catch((error: unknown) => {
        if (!options) forgetRequestGeo(reqCtx, pending);
        throw error;
      });
      if (!options) rememberRequestGeo(reqCtx, pending);
      return pending;
    },
  });
}

export function resolveRequestGeo(
  reqCtx: RequestContext<any>,
  options?: ResolveGeoOptions,
): Promise<RequestGeo> {
  if (!reqCtx || typeof reqCtx !== "object") {
    throw new TypeError("Invalid request context for geo resolution");
  }
  if (!options) {
    const remembered = rememberedRequestGeo(reqCtx);
    if (remembered) return remembered;
  }
  const pending = computeRequestGeo(reqCtx, options).catch((error: unknown) => {
    if (!options) forgetRequestGeo(reqCtx, pending);
    throw error;
  });
  if (!options) rememberRequestGeo(reqCtx, pending);
  return pending;
}

export const resolveGeo = resolveRequestGeo;

export function resolveClientIp(
  reqCtx: RequestContext<any>,
  options?: Readonly<{
    ipAddress?: string;
    trustProxy?: boolean;
    trustedClientIpHeaders?: readonly string[];
  }>,
): string | undefined {
  if (options?.ipAddress !== undefined) {
    return normalizeIpAddress(options.ipAddress);
  }

  const cf = readRecord(reqCtx.cf);
  const deployment = reqCtx.app?.platform?.deployment;
  const config = reqCtx.app?.configuration;

  const explicitHeaders =
    options?.trustedClientIpHeaders ?? config?.trustedClientIpHeaders;
  if (explicitHeaders !== undefined) {
    return readIpFromHeaders(reqCtx.headers, explicitHeaders);
  }

  const trustProxy = options?.trustProxy ?? config?.trustProxy;
  if (cf || deployment === "workers") {
    const edge = readIpFromHeaders(reqCtx.headers, ["cf-connecting-ip"]);
    if (edge) return edge;
  }
  const peer = readIpFromHeaders(reqCtx.headers, [connectionIpHeader]);
  if (trustProxy !== true) return peer;
  return readIpFromHeaders(reqCtx.headers, ["x-forwarded-for"]) ?? peer;
}

async function computeRequestGeo(
  reqCtx: RequestContext<any>,
  options?: ResolveGeoOptions,
  shouldLookupIp?: (ip: string) => boolean,
): Promise<RequestGeo> {
  const cf = readRecord(reqCtx.cf);
  const ipAddress = resolveClientIp(reqCtx, options);
  const cfLookup = cf ? extractCloudflareGeo(cf) : undefined;
  const edgeColo = cf ? normalizeText(cf.colo) : undefined;

  const headerNames =
    options?.trustedClientIpHeaders ?? reqCtx.app?.configuration?.trustedClientIpHeaders;
  const trustsHeaders =
    (options?.trustProxy ?? reqCtx.app?.configuration?.trustProxy) === true ||
    Boolean(headerNames?.includes("cf-ipcountry"));

  const headerCountryCode = trustsHeaders
    ? normalizeCountryCode(reqCtx.headers.get("cf-ipcountry"))
    : undefined;

  let dbLookup: GeoLookupResult | undefined;
  let dbDescriptor: GeoDescriptor | undefined;

  if (ipAddress && needsGeoDatabaseLookup(cfLookup, cf) && shouldLookupIp?.(ipAddress) !== false) {
    const geoProvider = await resolveGeoProvider(options?.geo);
    if (geoProvider) {
      dbDescriptor = geoProvider.describe();
      if (dbDescriptor.provider !== "none") {
        dbLookup = await geoProvider.lookupIp(ipAddress);
      }
    }
  }

  const merged: GeoLookupResult = {
    ...(dbLookup ?? {}),
    ...(headerCountryCode && !dbLookup?.countryCode
      ? { countryCode: headerCountryCode }
      : {}),
    ...(cfLookup ? stripUndefined(cfLookup) : {}),
    ...(cfLookup?.countryCode === undefined &&
    headerCountryCode &&
    !dbLookup?.countryCode
      ? { countryCode: headerCountryCode }
      : {}),
  };

  const hasCfFields = Boolean(cfLookup && hasGeoFields(cfLookup)) || Boolean(edgeColo);
  const hasDbFields = Boolean(dbLookup && hasGeoFields(dbLookup));
  const hasHeaderFields = Boolean(headerCountryCode);

  const source: GeoSource = hasCfFields
    ? "cloudflare"
    : hasDbFields
      ? "geoip"
      : hasHeaderFields
        ? "headers"
        : "none";

  const capabilityLevel: GeoCapabilityLevel =
    cf && hasCfFields
      ? "full"
      : hasDbFields
        ? dbDescriptor?.availability.city
          ? "full"
          : "basic"
        : hasHeaderFields
          ? "basic"
          : "none";

  return Object.freeze({
    source,
    capabilityLevel,
    ...(ipAddress ? { ipAddress } : {}),
    ...(merged.countryCode ? { countryCode: merged.countryCode } : {}),
    ...(merged.regionCode ? { regionCode: merged.regionCode } : {}),
    ...(merged.regionName ? { regionName: merged.regionName } : {}),
    ...(merged.city ? { city: merged.city } : {}),
    ...(merged.continentCode ? { continentCode: merged.continentCode } : {}),
    ...(merged.postalCode ? { postalCode: merged.postalCode } : {}),
    ...(merged.latitude !== undefined ? { latitude: merged.latitude } : {}),
    ...(merged.longitude !== undefined ? { longitude: merged.longitude } : {}),
    ...(merged.timezone ? { timezone: merged.timezone } : {}),
    ...(merged.asn !== undefined ? { asn: merged.asn } : {}),
    ...(merged.asOrganization ? { asOrganization: merged.asOrganization } : {}),
    ...(merged.metroCode ? { metroCode: merged.metroCode } : {}),
    ...(merged.isEuCountry !== undefined ? { isEuCountry: merged.isEuCountry } : {}),
    ...(edgeColo ? { edgeColo } : {}),
  });
}

async function resolveGeoProvider(
  override?: Geo | (() => Geo | Promise<Geo>),
): Promise<Geo | undefined> {
  if (override !== undefined) {
    return typeof override === "function" ? await override() : override;
  }
  return undefined;
}

function needsGeoDatabaseLookup(
  cfLookup: GeoLookupResult | undefined,
  cf: Record<string, unknown> | undefined,
): boolean {
  if (!cf || !cfLookup) return true;
  return cfLookup.countryCode === undefined;
}

function extractCloudflareGeo(cf: Record<string, unknown>): GeoLookupResult {
  const countryCode = normalizeCountryCode(cf.country ?? cf.countryCode);
  const regionCode = normalizeText(cf.regionCode);
  const regionName = normalizeText(cf.region ?? cf.regionName);
  const city = normalizeText(cf.city);
  const continentCode = normalizeContinentCode(cf.continent ?? cf.continentCode);
  const postalCode = normalizeText(cf.postalCode);
  const latitude = normalizeCoordinate(cf.latitude, -90, 90);
  const longitude = normalizeCoordinate(cf.longitude, -180, 180);
  const timezone = normalizeText(cf.timezone);
  const asn = normalizePositiveInteger(cf.asn);
  const asOrganization = normalizeText(cf.asOrganization);
  const metroCode = normalizeText(cf.metroCode);
  const isEuCountry = normalizeEuFlag(cf.isEUCountry ?? cf.isEuCountry);

  return {
    ...(countryCode ? { countryCode } : {}),
    ...(regionCode ? { regionCode } : {}),
    ...(regionName ? { regionName } : {}),
    ...(city ? { city } : {}),
    ...(continentCode ? { continentCode } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    ...(timezone ? { timezone } : {}),
    ...(asn !== undefined ? { asn } : {}),
    ...(asOrganization ? { asOrganization } : {}),
    ...(metroCode ? { metroCode } : {}),
    ...(isEuCountry !== undefined ? { isEuCountry } : {}),
  };
}

function readIpFromHeaders(
  headers: Headers,
  headerNames: readonly string[],
): string | undefined {
  for (const name of headerNames) {
    const raw = headers.get(name);
    if (!raw) continue;
    const candidate = name.toLowerCase() === "x-forwarded-for"
      ? (raw.split(",").map((part) => part.trim()).filter(Boolean).at(-1) ?? "")
      : (raw.split(",", 1)[0]?.trim() ?? "");
    const normalized = normalizeIpAddress(candidate);
    if (normalized) return normalized;
  }
  return undefined;
}

function normalizeIpAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let candidate = value.trim();
  if (!candidate) return undefined;
  if (candidate.startsWith("[") && candidate.includes("]")) {
    const closeIndex = candidate.indexOf("]");
    candidate = candidate.slice(1, closeIndex);
  }
  return isIpAddress(candidate) ? candidate : undefined;
}

function normalizeCountryCode(value: unknown): string | undefined {
  const normalized = normalizeText(value)?.toUpperCase();
  if (!normalized || normalized === "XX" || normalized === "T1") {
    return undefined;
  }
  return /^[A-Z]{2}$/.test(normalized) ? normalized : undefined;
}

function normalizeContinentCode(value: unknown): string | undefined {
  const normalized = normalizeText(value)?.toUpperCase();
  return normalized && /^[A-Z]{2}$/.test(normalized) ? normalized : undefined;
}

function normalizeText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizePositiveInteger(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function normalizeCoordinate(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

function normalizeEuFlag(value: unknown): boolean | undefined {
  if (value === true || value === "1") return true;
  if (value === false || value === "0") return false;
  return undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function hasGeoFields(result: GeoLookupResult): boolean {
  return Object.values(result).some((value) => value !== undefined);
}

function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  const output: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      (output as Record<string, unknown>)[key] = item;
    }
  }
  return output;
}
