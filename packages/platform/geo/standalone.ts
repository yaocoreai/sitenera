import { readGeoDbPath } from "@platform/environment/read.ts";
import { createNoopGeo, isIpAddress, type Geo, type GeoLookupResult } from "@platform/geo/geo.ts";

export type NodeMmdbGeoOptions = Readonly<{
  countryDbPath?: string;
  cityDbPath?: string;
  asnDbPath?: string;
}>;

type MmdbReader = {
  city(ipAddress: string): MmdbCity;
  country(ipAddress: string): MmdbCountry;
  asn(ipAddress: string): MmdbAsn;
};

type MmdbCity = {
  country?: { isoCode?: string; isInEuropeanUnion?: boolean };
  subdivisions?: ReadonlyArray<{ isoCode?: string; names?: { en?: string } }>;
  city?: { names?: { en?: string } };
  location?: {
    latitude?: number;
    longitude?: number;
    timeZone?: string;
    metroCode?: number;
  };
  postal?: { code?: string };
  continent?: { code?: string };
};

type MmdbCountry = {
  country?: { isoCode?: string; isInEuropeanUnion?: boolean };
  continent?: { code?: string };
};

type MmdbAsn = {
  autonomousSystemNumber?: number;
  autonomousSystemOrganization?: string;
};

type MaxmindModule = {
  Reader: { open(filePath: string): Promise<MmdbReader> };
  AddressNotFoundError: new (...args: never[]) => Error;
};

type ReaderLoader = {
  configured: boolean;
  load(): Promise<MmdbReader | undefined>;
  module(): Promise<MaxmindModule>;
  addressNotFoundError(): Promise<MaxmindModule["AddressNotFoundError"] | undefined>;
};

const packagedDatabaseFiles = {
  country: "GeoLite2-Country.mmdb",
  city: "GeoLite2-City.mmdb",
  asn: "GeoLite2-ASN.mmdb",
} as const;

export async function openGeo(
  environment: Readonly<Record<string, unknown>>,
): Promise<Geo> {
  const packaged = await findPackagedDatabases();
  return createNodeMmdbGeo({
    countryDbPath: readGeoDbPath(environment, "country") ?? packaged.country,
    cityDbPath: readGeoDbPath(environment, "city") ?? packaged.city,
    asnDbPath: readGeoDbPath(environment, "asn") ?? packaged.asn,
  });
}

export function createNodeMmdbGeo(options: NodeMmdbGeoOptions = {}): Geo {
  const availability = {
    country: Boolean(options.countryDbPath || options.cityDbPath),
    city: Boolean(options.cityDbPath),
    asn: Boolean(options.asnDbPath),
  };
  if (!availability.country && !availability.city && !availability.asn) {
    return createNoopGeo();
  }

  let maxmind: Promise<MaxmindModule> | undefined;
  const loadMaxmind = () => {
    maxmind ??= importMaxmind();
    return maxmind;
  };
  const countryReader = createReaderLoader(options.countryDbPath, loadMaxmind);
  const cityReader = createReaderLoader(options.cityDbPath, loadMaxmind);
  const asnReader = createReaderLoader(options.asnDbPath, loadMaxmind);

  return Object.freeze({
    describe: () =>
      Object.freeze({
        provider: "maxmind-mmdb" as const,
        availability: Object.freeze({ ...availability }),
      }),
    async lookupIp(ipAddress: string): Promise<GeoLookupResult | undefined> {
      if (!isIpAddress(ipAddress)) return undefined;
      const city = await lookupCity(cityReader, ipAddress);
      const mappedCity = city ? mapCity(city) : undefined;
      const country = mappedCity?.countryCode
        ? undefined
        : await lookupCountry(countryReader, ipAddress);
      const asn = await lookupAsn(asnReader, ipAddress);
      const result = {
        ...(country ? mapCountry(country) : {}),
        ...(mappedCity ?? {}),
        ...(asn ? mapAsn(asn) : {}),
      };
      return Object.values(result).some((value) => value !== undefined) ? result : undefined;
    },
  });
}

function createReaderLoader(
  filePath: string | undefined,
  loadMaxmind: () => Promise<MaxmindModule>,
): ReaderLoader {
  let addressNotFound: Promise<MaxmindModule["AddressNotFoundError"]> | undefined;
  const module = () => loadMaxmind();
  const addressNotFoundError = () => {
    addressNotFound ??= loadMaxmind().then((loaded) => loaded.AddressNotFoundError);
    return addressNotFound;
  };
  if (!filePath) {
    return { configured: false, load: async () => undefined, module, addressNotFoundError };
  }
  let reader: Promise<MmdbReader> | undefined;
  return {
    configured: true,
    module,
    addressNotFoundError,
    load() {
      reader ??= loadMaxmind()
        .then((mod) => mod.Reader.open(filePath))
        .catch((error: unknown) => {
          reader = undefined;
          throw error;
        });
      return reader;
    },
  };
}

async function lookupCity(loader: ReaderLoader, ipAddress: string) {
  return lookup(loader, (reader) => reader.city(ipAddress));
}

async function lookupCountry(loader: ReaderLoader, ipAddress: string) {
  return lookup(loader, (reader) => reader.country(ipAddress));
}

async function lookupAsn(loader: ReaderLoader, ipAddress: string) {
  return lookup(loader, (reader) => reader.asn(ipAddress));
}

async function lookup<T>(
  loader: ReaderLoader,
  read: (reader: MmdbReader) => T,
): Promise<T | undefined> {
  if (!loader.configured) return undefined;
  const reader = await loader.load();
  if (!reader) return undefined;
  try {
    return read(reader);
  } catch (error) {
    const AddressNotFoundError = await loader.addressNotFoundError();
    if (AddressNotFoundError && error instanceof AddressNotFoundError) return undefined;
    throw error;
  }
}

function mapCity(result: MmdbCity): GeoLookupResult {
  const countryCode = normalizeCountry(result.country?.isoCode);
  const regionCode = text(result.subdivisions?.[0]?.isoCode);
  const regionName = text(result.subdivisions?.[0]?.names?.en);
  const city = text(result.city?.names?.en);
  const timezone = text(result.location?.timeZone);
  const postalCode = text(result.postal?.code);
  const continentCode = text(result.continent?.code)?.toUpperCase();
  const latitude = coordinate(result.location?.latitude, -90, 90);
  const longitude = coordinate(result.location?.longitude, -180, 180);
  const metroCode = metro(result.location?.metroCode);
  const isEuCountry = euFlag(result.country?.isInEuropeanUnion);
  return {
    ...(countryCode ? { countryCode } : {}),
    ...(regionCode ? { regionCode } : {}),
    ...(regionName ? { regionName } : {}),
    ...(city ? { city } : {}),
    ...(timezone ? { timezone } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(continentCode ? { continentCode } : {}),
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    ...(metroCode ? { metroCode } : {}),
    ...(isEuCountry !== undefined ? { isEuCountry } : {}),
  };
}

function mapCountry(result: MmdbCountry): GeoLookupResult {
  const countryCode = normalizeCountry(result.country?.isoCode);
  const continentCode = text(result.continent?.code)?.toUpperCase();
  const isEuCountry = euFlag(result.country?.isInEuropeanUnion);
  return {
    ...(countryCode ? { countryCode } : {}),
    ...(continentCode ? { continentCode } : {}),
    ...(isEuCountry !== undefined ? { isEuCountry } : {}),
  };
}

function mapAsn(result: MmdbAsn): GeoLookupResult {
  const asOrganization = text(result.autonomousSystemOrganization);
  return {
    ...(typeof result.autonomousSystemNumber === "number"
      ? { asn: result.autonomousSystemNumber }
      : {}),
    ...(asOrganization ? { asOrganization } : {}),
  };
}

async function importMaxmind(): Promise<MaxmindModule> {
  const specifier = "@maxmind/geoip2-node";
  try {
    return (await import(/* @vite-ignore */ specifier)) as MaxmindModule;
  } catch (error) {
    throw new Error(
      "GeoIP database is configured but @maxmind/geoip2-node is not installed",
      { cause: error },
    );
  }
}

async function findPackagedDatabases(): Promise<{
  country?: string;
  city?: string;
  asn?: string;
}> {
  const path = await importSpecifier<{
    dirname(value: string): string;
    join(...parts: string[]): string;
  }>("node:path");
  const url = await importSpecifier<{ fileURLToPath(value: string): string }>("node:url");
  const fs = await importSpecifier<{ existsSync(value: string): boolean }>("node:fs");
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.();
  const directories = [
    path.join(here, "data"),
    ...(cwd
      ? [
          path.join(cwd, "deploy", "standalone", "sitenera", "server", "geo"),
          path.join(cwd, "deploy", "container", "sitenera", "dist", "server", "geo"),
          path.join(cwd, "dist", "server", "geo"),
        ]
      : []),
  ];
  const resolve = (fileName: string) =>
    directories
      .map((directory) => path.join(directory, fileName))
      .find((candidate) => fs.existsSync(candidate));
  return {
    country: resolve(packagedDatabaseFiles.country),
    city: resolve(packagedDatabaseFiles.city),
    asn: resolve(packagedDatabaseFiles.asn),
  };
}

function importSpecifier<T>(specifier: string): Promise<T> {
  return import(/* @vite-ignore */ specifier) as Promise<T>;
}

function text(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function normalizeCountry(value: string | undefined): string | undefined {
  const normalized = text(value)?.toUpperCase();
  return normalized && /^[A-Z]{2}$/.test(normalized) ? normalized : undefined;
}

function coordinate(value: number | undefined, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;
}

function metro(value: number | undefined): string | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : undefined;
}

function euFlag(value: boolean | undefined): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
