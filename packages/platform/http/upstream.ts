export const hostLookup = {
  async addresses(host: string): Promise<readonly string[] | undefined> {
    const node = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
    if (!node) return undefined;
    let dns: {
      lookup(
        hostname: string,
        options: { all: true; verbatim: true },
      ): Promise<ReadonlyArray<{ address: string }>>;
    };
    try {
      const specifier = "node:dns/promises";
      dns = (await import(/* @vite-ignore */ specifier)) as typeof dns;
    } catch {
      return undefined;
    }
    try {
      const records = await dns.lookup(host, { all: true, verbatim: true });
      return records.map((record) => record.address);
    } catch {
      return [];
    }
  },
};

export function blockedUpstreamAddress(value: string) {
  const url = upstreamUrl(value);
  if (!url) return true;
  return privateHost(url.hostname);
}

export async function resolvedUpstreamBlocked(
  address: string,
  options?: {
    skipDns?: boolean;
    lookup?: (host: string) => Promise<readonly string[] | undefined>;
  },
) {
  if (blockedUpstreamAddress(address)) return true;
  if (options?.skipDns) return false;
  const host = upstreamHost(address);
  if (!host) return true;
  const addresses = await (options?.lookup ?? ((name: string) => hostLookup.addresses(name)))(host);
  if (!addresses) return false;
  return addresses.length === 0 || addresses.some((item) => privateAddress(item));
}

export function upstreamHost(value: string) {
  return upstreamUrl(value)?.hostname;
}

export function privateAddress(value: string) {
  const bare = value.toLowerCase().split("%", 1)[0] ?? "";
  const ipv4 = ipv4Address(bare);
  if (ipv4) return privateIpv4(ipv4);
  if (bare.includes(":")) return privateIpv6(bare);
  return false;
}

function upstreamUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
  return url;
}

function privateHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!bare || bare === "localhost" || bare.endsWith(".localhost")) return true;
  const ipv4 = ipv4Address(bare);
  if (ipv4) return privateIpv4(ipv4);
  if (bare.includes(":")) return privateIpv6(bare);
  return false;
}

function ipv4Address(value: string) {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped?.[1]) return mapped[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(value);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    if (high <= 0xffff && low <= 0xffff) return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) ? value : undefined;
}

function privateIpv4(value: string) {
  const parts = value.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function privateIpv6(value: string) {
  const address = value.split("%", 1)[0]?.toLowerCase() ?? "";
  if (address === "::" || address === "::1") return true;
  if (address.startsWith("fc") || address.startsWith("fd")) return true;
  return /^fe[89ab]/.test(address);
}
