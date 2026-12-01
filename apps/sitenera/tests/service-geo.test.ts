import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { openGeo } from "@platform/geo/index.ts";
import { connectionIpHeader } from "@platform/geo/connection.ts";
import { createNodeMmdbGeo } from "@platform/geo/standalone.ts";
import { appCapabilities } from "@service/app/capabilities.ts";
import { createAppContext } from "@service/common/app/context.ts";
import type { GeoLookupResult } from "@platform/geo/geo.ts";

const dataFile = (name: string) =>
  fileURLToPath(new URL(`../../../packages/platform/geo/data/${name}`, import.meta.url));

const packaged = {
  country: existsSync(dataFile("GeoLite2-Country.mmdb")),
  city: existsSync(dataFile("GeoLite2-City.mmdb")),
  asn: existsSync(dataFile("GeoLite2-ASN.mmdb")),
};

describe("packaged geo database", () => {
  it("looks up whichever GeoLite2 databases are packaged on standalone and container", { skip: !packaged.country }, async () => {
    for (const deployment of ["standalone", "container"] as const) {
      const geo = await openGeo(deployment, {});
      assert.deepEqual(geo.describe(), {
        provider: "maxmind-mmdb",
        availability: {
          country: packaged.country || packaged.city,
          city: packaged.city,
          asn: packaged.asn,
        },
      });
      assertLookup(await geo.lookupIp("8.8.8.8"), {
        countryCode: "US",
        continentCode: "NA",
      });
      assertLookup(await geo.lookupIp("223.5.5.5"), {
        countryCode: "CN",
        continentCode: "AS",
      });
      assert.equal(await geo.lookupIp("127.0.0.1"), undefined);
    }
  });

  it("keeps workers on request.cf and ignores the packaged files", async () => {
    const geo = await openGeo("workers", {
      GEOIP_COUNTRY_DB_PATH: dataFile("GeoLite2-Country.mmdb"),
      GEOIP_CITY_DB_PATH: dataFile("GeoLite2-City.mmdb"),
      GEOIP_ASN_DB_PATH: dataFile("GeoLite2-ASN.mmdb"),
    });
    assert.deepEqual(geo.describe(), {
      provider: "none",
      availability: { country: false, city: false, asn: false },
    });
    assert.equal(await geo.lookupIp("8.8.8.8"), undefined);
  });

  it("uses each GEOIP path instead of the packaged file of the same kind", async () => {
    const overridden = await openGeo("standalone", {
      GEOIP_COUNTRY_DB_PATH: "/tmp/sitenera-missing-country.mmdb",
      GEOIP_CITY_DB_PATH: "/tmp/sitenera-missing-city.mmdb",
      GEOIP_ASN_DB_PATH: "/tmp/sitenera-missing-asn.mmdb",
    });
    assert.equal(overridden.describe().availability.country, true);
    assert.equal(overridden.describe().availability.city, true);
    assert.equal(overridden.describe().availability.asn, true);
    await assert.rejects(() => overridden.lookupIp("8.8.8.8"));

    const country = createNodeMmdbGeo({
      countryDbPath: "/tmp/sitenera-missing-country.mmdb",
    });
    assert.equal(country.describe().availability.country, true);
    await assert.rejects(() => country.lookupIp("8.8.8.8"));

    const city = createNodeMmdbGeo({
      cityDbPath: "/tmp/sitenera-missing-city.mmdb",
    });
    assert.equal(city.describe().availability.city, true);
    await assert.rejects(() => city.lookupIp("8.8.8.8"));

    const asn = createNodeMmdbGeo({
      asnDbPath: "/tmp/sitenera-missing-asn.mmdb",
    });
    assert.equal(asn.describe().availability.asn, true);
    await assert.rejects(() => asn.lookupIp("8.8.8.8"));
  });

  it("exposes the packaged database through app.geo()", { skip: !packaged.country }, async () => {
    const app = createAppContext({
      platform: { deployment: "standalone", mode: "test", environment: {} },
      configuration: { allowedOrigins: [] },
      capabilities: appCapabilities,
    });
    const geo = await app.geo();
    const described = await geo.describe();
    assert.equal(described.provider, "maxmind-mmdb");
    assert.deepEqual(described.availability, {
      country: packaged.country || packaged.city,
      city: packaged.city,
      asn: packaged.asn,
    });
    assertLookup(await geo.lookupIp("8.8.8.8"), {
      countryCode: "US",
      continentCode: "NA",
    });
  });

  it("preserves private address lookups with a configured GeoIP database", async () => {
    const app = createAppContext({
      platform: {
        deployment: "standalone", mode: "test",
        environment: { GEOIP_CITY_DB_PATH: "/tmp/sitenera-missing-private-city.mmdb" },
      },
      configuration: { allowedOrigins: [] },
      capabilities: appCapabilities,
    });
    const geo = await app.geo();
    const headers = new Headers({ [connectionIpHeader]: "192.168.0.1" });
    await assert.rejects(geo.resolve({ app, headers } as never), /sitenera-missing-private-city/);
  });
});

function assertLookup(
  result: GeoLookupResult | undefined,
  expected: { countryCode: string; continentCode: string },
) {
  assert.ok(result);
  assert.equal(result.countryCode, expected.countryCode);
  assert.equal(result.continentCode, expected.continentCode);
  if (packaged.city) {
    assert.equal(typeof result.latitude, "number");
    assert.equal(typeof result.longitude, "number");
  } else {
    assert.equal(result.city, undefined);
    assert.equal(result.latitude, undefined);
    assert.equal(result.longitude, undefined);
  }
  if (packaged.asn) {
    assert.equal(typeof result.asn, "number");
    assert.equal(typeof result.asOrganization, "string");
  } else {
    assert.equal(result.asn, undefined);
    assert.equal(result.asOrganization, undefined);
  }
}

describe("request geo memo", () => {
  it("reuses one request result and skips the database when Cloudflare already has a country", async () => {
    const { createGeoService, bindGeoRequest } = await import("@service/common/geo/service.ts");
    const requestModule = new URL("../../../packages/platform/geo/request.ts?request-bundle", import.meta.url);
    const { copyRequestGeo }: typeof import("@platform/geo/request.ts") = await import(requestModule.href);
    let lookups = 0, opens = 0;
    const geo = createGeoService({
      geo: async () => {
        opens++;
        return {
          describe: () => ({ provider: "maxmind-mmdb", availability: { country: true, city: true, asn: true } }),
          lookupIp: async () => {
            lookups += 1;
            return { countryCode: "JP", city: "Tokyo" };
          },
        };
      },
      shouldLookupIp: ip => ip !== "192.168.0.1",
    });
    const request = new Request("https://example.test/", { headers: { "cf-connecting-ip": "8.8.8.8" } });
    const firstCtx = { headers: request.headers, cf: { country: "US", regionCode: "CA" } };
    bindGeoRequest(firstCtx, request);
    const first = await geo.resolve(firstCtx as never);
    const forwarded = new Request("https://theme.internal/public/cms-page/get");
    copyRequestGeo(request, forwarded);
    const secondCtx = { headers: forwarded.headers, cf: { country: "US", regionCode: "CA" } };
    bindGeoRequest(secondCtx, forwarded);
    assert.equal(await geo.resolve(secondCtx as never), first);
    assert.equal(first.countryCode, "US");
    assert.equal(first.city, undefined);
    assert.equal(lookups, 0);
    assert.equal((await geo.resolve({ headers: new Headers() } as never)).source, "none");
    const local = { headers: new Headers({ [connectionIpHeader]: "192.168.0.1" }) };
    assert.equal((await geo.resolve(local as never)).ipAddress, "192.168.0.1");
    assert.equal(await geo.lookupIp("192.168.0.1"), undefined);
    assert.equal(opens, 0);

    const publicHeaders = new Headers({ [connectionIpHeader]: "8.8.8.8" });
    const [fromRequest, fromIp] = await Promise.all([
      geo.resolve({ headers: publicHeaders } as never),
      geo.lookupIp("8.8.8.8"),
    ]);
    assert.equal(fromRequest.countryCode, "JP");
    assert.equal(fromIp?.countryCode, "JP");
    assert.equal(opens, 1);
    assert.equal(lookups, 2);
  });
});
