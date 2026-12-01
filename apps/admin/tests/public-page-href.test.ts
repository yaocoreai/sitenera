import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import test from "node:test";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

test("a host language without a domain has no public page url", async () => {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
  });
  try {
    const mod = await server.ssrLoadModule("/features/cms/site/lib/public-url.ts") as {
      publicPageHref: (path: string, locale: string, site: unknown) => string | undefined;
      publicRecordHref: (path: string, site: unknown, domainHost?: string) => string | undefined;
    };
    const site = {
      defaultLocale: "zh-cn",
      supportedLocales: ["zh-cn", "en-us"],
      localeRouting: "host",
      domains: [{ host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" }],
    };
    assert.equal(mod.publicPageHref("/about", "zh-cn", site), undefined);
    const published = mod.publicPageHref("/about", "en-us", site);
    assert.ok(published);
    const url = new URL(published);
    assert.equal(url.hostname, "en.example");
    assert.equal(url.pathname, "/about");
    const devSite = {
      ...site,
      localeRouting: "host" as const,
      publicOrigin: "http://localhost:3000",
      domains: [
        { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
        { host: "zh.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
      ],
    };
    assert.equal(mod.publicPageHref("/about", "zh-cn", devSite), "http://localhost:3000/about");
    assert.equal(mod.publicPageHref("/about", "zh-cn", { ...devSite, localeRouting: "path" }), "http://localhost:3000/zh-cn/about");
    assert.equal(mod.publicPageHref("/about", "en-us", { ...devSite, publicOrigin: "https://en.example" }), "https://en.example/about");
    assert.equal(
      mod.publicRecordHref("/robots.txt", devSite, "zh.example"),
      "http://localhost:3000/robots.txt",
    );
  } finally {
    await server.close();
  }
});
