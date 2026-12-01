export type GeoProviderName = "none" | "maxmind-mmdb";

export type GeoDatasetAvailability = Readonly<{
  country: boolean;
  city: boolean;
  asn: boolean;
}>;

export type GeoDescriptor = Readonly<{
  provider: GeoProviderName;
  availability: GeoDatasetAvailability;
}>;

export type GeoLookupResult = Readonly<{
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
}>;

export interface Geo {
  describe(): GeoDescriptor;
  lookupIp(ipAddress: string): Promise<GeoLookupResult | undefined>;
}

const noopAvailability: GeoDatasetAvailability = Object.freeze({
  country: false,
  city: false,
  asn: false,
});

const noopDescriptor: GeoDescriptor = Object.freeze({
  provider: "none",
  availability: noopAvailability,
});

const noopGeo: Geo = Object.freeze({
  describe: () => noopDescriptor,
  lookupIp: async () => undefined,
});

export function createNoopGeo(): Geo {
  return noopGeo;
}

export function isIpAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return isIpv4Address(trimmed) || isIpv6Address(trimmed);
}

function isIpv4Address(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const num = Number(part);
    if (num < 0 || num > 255) return false;
  }
  return true;
}

function isIpv6Address(value: string): boolean {
  const zoneIndex = value.indexOf("%");
  const address = zoneIndex === -1 ? value : value.slice(0, zoneIndex);
  if (!address || zoneIndex === 0) return false;
  if (zoneIndex !== -1 && !value.slice(zoneIndex + 1).trim()) return false;

  const doubleColonParts = address.split("::");
  if (doubleColonParts.length > 2) return false;

  const leftRaw = doubleColonParts[0] ?? "";
  const rightRaw = doubleColonParts[1];
  const leftGroups = leftRaw ? leftRaw.split(":") : [];
  const rightGroups = rightRaw !== undefined && rightRaw !== "" ? rightRaw.split(":") : [];

  let ipv4Groups = 0;
  const trailingGroup = rightRaw !== undefined ? rightGroups.at(-1) : leftGroups.at(-1);
  if (trailingGroup && trailingGroup.includes(".")) {
    if (!isIpv4Address(trailingGroup)) return false;
    ipv4Groups = 2;
    if (rightRaw !== undefined) {
      rightGroups.pop();
    } else {
      leftGroups.pop();
    }
  }

  for (const group of [...leftGroups, ...rightGroups]) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return false;
  }

  const totalGroups = leftGroups.length + rightGroups.length + ipv4Groups;
  if (doubleColonParts.length === 2) {
    return totalGroups < 8;
  }
  return totalGroups === 8;
}
