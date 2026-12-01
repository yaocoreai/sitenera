# Service Geolocation

## Description

`app.geo()` resolves geographic information from an IP address or request. Node can use GeoLite2 databases; Workers read location from Cloudflare request fields and have no local GeoIP database for independent IP lookups.

## How It Works

`describe()` reports the provider and availability of country, city, and ASN data; `lookupIp()` looks up an IP; `resolve(ctx)` resolves the current request's address and geographic fields. Calls without explicit options reuse the result for the same request. The Workers standalone GeoIP provider is `none`, so `lookupIp()` returns no result. When Cloudflare already supplies a country, the database is not queried just to fill in city or ASN. On Node, country, city, and ASN data files are independently available; one missing file does not disable the others.

The Node HTTP entry records the connection peer; `X-Forwarded-For`'s last hop is used only when `TRUST_PROXY=true`. Workers prefer `CF-Connecting-IP`. If call options or application configuration explicitly supply `trustedClientIpHeaders`, the list replaces default address-source selection. See [Environment Variables](environment.md) for database paths and proxy configuration. GeoLite2 files are copied only to standalone and container builds.

## Example

```ts
const geo = await app.geo();
const available = await geo.describe();
const address = await geo.lookupIp("203.0.113.10");
const visit = await geo.resolve(ctx);
```

An in-process `call` can supply the request's `cf` data.

## Bundled GeoLite databases

This product includes GeoLite Data created by MaxMind, available from [MaxMind](https://www.maxmind.com). The database files are governed by the applicable [GeoLite End User License Agreement](https://www.maxmind.com/en/geolite/eula).

| Database | Build date (UTC) |
| --- | --- |
| ASN | 2026-10-17 |
| City | 2026-10-13 |
| Country | 2026-05-12 |

For release builds, use current snapshots from the [MaxMind download instructions](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/). MaxMind's [update requirements](https://support.maxmind.com/knowledge-base/articles/maintain-up-to-date-data) cover retention of superseded snapshots. The three filenames belong in `packages/platform/geo/data/`.

## Entry Points

- `packages/service/common/geo/service.ts`: request resolution and result reuse.
- `packages/platform/geo/index.ts`: runtime driver selection.
- `packages/platform/geo/data`: bundled GeoLite2 ASN, City, and Country databases.

An independent GeoIP provider is unavailable on Workers, where request geography supplies the country when present. Node initializes GeoIP when needed. Built-in GeoLite2 skips private and local addresses, and custom databases retain their own lookup behavior. The country, city, and ASN files are available independently.
