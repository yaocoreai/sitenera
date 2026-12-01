import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { postIndexNow } from "@service/features/cms/domain/indexnow.ts";
import { submitDomainIndexNow } from "@service/features/cms/domain/submit.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";

const key = "0123456789abcdef";

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-indexnow-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function fetchOf(status: number, calls: unknown[]) {
  const fetchImpl: typeof fetch = async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response(null, { status });
  };
  return fetchImpl;
}

describe("domain IndexNow", () => {
  it("submits indexable URLs for the linked key file and skips aliases", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "www.example.com", canonicalPolicy: "independent" }],
      });
      const domains = createCmsDomainService(database);
      const domain = (await domains.list(site.id, { offset: 0, limit: 10 })).items[0];
      assert.ok(domain);
      const files = createCmsSiteFileService(database);
      const file = await files.create(site.id, {
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      const linked = await domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: file.id });
      assert.equal(linked.indexNowFileId, file.id);
      const module = await createCmsModuleService(database).create(site.id, {
        key: "pages",
        name: "Pages",
        type: "page",
        routePrefix: "",
      });
    await installEntityFixture(database, module.id, { key: module.key });
      const entries = createCmsEntryService(database);
      const hello = await entries.create(module.id, { page: { routeKey: "/hello", templateKey: "page" } });
      const hidden = await entries.create(module.id, { page: { routeKey: "/hidden", templateKey: "page" } });
      const omitted = await entries.create(module.id, { page: { routeKey: "/omitted", templateKey: "page" } });
      const localeHidden = await entries.create(module.id, { page: { routeKey: "/locale-hidden", templateKey: "page" } });
      assert.ok(hello.page && hidden.page && omitted.page && localeHidden.page);
      const seo = createCmsSeoService(database);
      await seo.savePage(hidden.page.id, { includeInSitemap: true, noindex: true, content: null });
      await seo.savePage(omitted.page.id, { includeInSitemap: false, noindex: false, content: null });
      await seo.saveLocale(localeHidden.page.id, { locale: "en", title: null, description: null, keywords: null, image: null, noindex: true });
      const alias = await domains.create(site.id, {
        host: "alias.example.com",
        canonicalPolicy: "alias",
        redirectTo: "https://www.example.com",
        redirectStatusCode: 301,
        indexNowFileId: file.id,
      });
      assert.equal(alias.indexNowFileId, null);
      const calls: unknown[] = [];
      const result = await submitDomainIndexNow(database, [linked.id, alias.id], undefined, fetchOf(200, calls));
      assert.deepEqual(calls, [{
        host: "www.example.com",
        key,
        keyLocation: `https://www.example.com/${key}.txt`,
        urlList: ["https://www.example.com/hello"],
      }]);
      assert.deepEqual(result.results.map((item) => [item.host, item.outcome, item.reason, item.urlCount]), [
        ["www.example.com", "submitted", null, 1],
        ["alias.example.com", "skipped", "alias", 0],
      ]);
    } finally {
      await close();
    }
  });

  it("rejects a key file that this domain does not serve and reports IndexNow backpressure", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [
          { host: "www.example.com", canonicalPolicy: "independent" },
          { host: "other.example.com", canonicalPolicy: "independent" },
        ],
      });
      const domains = createCmsDomainService(database);
      const listed = await domains.list(site.id, { offset: 0, limit: 10 });
      const domain = listed.items.find((item) => item.host === "www.example.com");
      const other = listed.items.find((item) => item.host === "other.example.com");
      assert.ok(domain && other);
      const files = createCmsSiteFileService(database);
      const foreign = await files.create(site.id, {
        domainId: other.id,
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      await assert.rejects(
        () => domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: foreign.id }),
        CmsValidationError,
      );
      const own = await files.create(site.id, {
        domainId: domain.id,
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      const linked = await domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: own.id });
      const module = await createCmsModuleService(database).create(site.id, {
        key: "pages",
        name: "Pages",
        type: "page",
        routePrefix: "",
      });
    await installEntityFixture(database, module.id, { key: module.key });
      await createCmsEntryService(database).create(module.id, { page: { routeKey: "/hello", templateKey: "page" } });
      const calls: unknown[] = [];
      const limited = await submitDomainIndexNow(database, [linked.id], undefined, fetchOf(429, calls));
      assert.equal(limited.results[0]?.reason, "rate_limit");
      assert.equal(calls.length, 1);
      await files.delete(own.id, own.revision);
      const cleared = (await domains.list(site.id, { offset: 0, limit: 10 })).items.find((item) => item.id === domain.id);
      assert.equal(cleared?.indexNowFileId, null);
      const skipped = await submitDomainIndexNow(database, [domain.id], undefined, fetchOf(200, calls));
      assert.equal(skipped.results[0]?.reason, "key");
      assert.equal(calls.length, 1);
    } finally {
      await close();
    }
  });

  it("keeps the domain file ahead of a site-wide file and clears the link when that file moves", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [
          { host: "www.example.com", canonicalPolicy: "independent" },
          { host: "other.example.com", canonicalPolicy: "independent" },
        ],
      });
      const domains = createCmsDomainService(database);
      const listed = await domains.list(site.id, { offset: 0, limit: 10 });
      const domain = listed.items.find((item) => item.host === "www.example.com");
      const other = listed.items.find((item) => item.host === "other.example.com");
      assert.ok(domain && other);
      const files = createCmsSiteFileService(database);
      const short = await files.create(site.id, {
        path: "/short.txt",
        content: { type: "text", text: "short" },
        contentType: "text/plain",
      });
      await assert.rejects(
        () => domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: short.id }),
        CmsValidationError,
      );
      const siteWide = await files.create(site.id, {
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      const own = await files.create(site.id, {
        domainId: domain.id,
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      await assert.rejects(
        () => domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: siteWide.id }),
        CmsValidationError,
      );
      const linked = await domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: own.id });
      await files.update(own.id, { expectedRevision: own.revision, domainId: other.id });
      const moved = (await domains.list(site.id, { offset: 0, limit: 10 })).items.find((item) => item.id === domain.id);
      assert.equal(moved?.indexNowFileId, null);
      const again = await files.create(site.id, {
        domainId: domain.id,
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      const relinked = await domains.update(domain.id, { expectedRevision: moved!.revision, indexNowFileId: again.id });
      const alias = await domains.update(domain.id, {
        expectedRevision: relinked.revision,
        canonicalPolicy: "alias",
        redirectTo: "https://other.example.com",
        redirectStatusCode: 301,
      });
      assert.equal(alias.indexNowFileId, null);
      assert.equal(linked.indexNowFileId, own.id);
      const linkedOther = await domains.update(other.id, { expectedRevision: other.revision, indexNowFileId: own.id });
      const calls: unknown[] = [];
      const skipped = await submitDomainIndexNow(database, [crypto.randomUUID(), linkedOther.id], undefined, fetchOf(200, calls));
      assert.deepEqual(skipped.results.map((item) => [item.reason, item.urlCount]), [
        ["missing", 0],
        ["empty", 0],
      ]);
      assert.equal(calls.length, 0);
    } finally {
      await close();
    }
  });

  it("clears the key when a site update turns the domain into an alias", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [
          { host: "www.example.com", canonicalPolicy: "independent" },
          { host: "other.example.com", canonicalPolicy: "independent" },
        ],
      });
      const domains = createCmsDomainService(database);
      const listed = await domains.list(site.id, { offset: 0, limit: 10 });
      const domain = listed.items.find((item) => item.host === "www.example.com");
      assert.ok(domain);
      const file = await createCmsSiteFileService(database).create(site.id, {
        path: `/${key}.txt`,
        content: { type: "text", text: key },
        contentType: "text/plain",
      });
      await domains.update(domain.id, { expectedRevision: domain.revision, indexNowFileId: file.id });
      const kept = await sites.update(site.id, {
        expectedRevision: site.revision,
        domains: [
          { host: "www.example.com", canonicalPolicy: "independent", defaultLocale: "en" },
          { host: "other.example.com", canonicalPolicy: "independent" },
        ],
      });
      assert.ok(kept);
      assert.equal(kept.domains.find((item) => item.host === "www.example.com")?.indexNowFileId, file.id);
      const saved = await sites.update(site.id, {
        expectedRevision: kept.revision,
        domains: [
          { host: "www.example.com", canonicalPolicy: "alias", redirectTo: "https://other.example.com", redirectStatusCode: 301 },
          { host: "other.example.com", canonicalPolicy: "independent" },
        ],
      });
      assert.ok(saved);
      assert.equal(saved.domains.find((item) => item.host === "www.example.com")?.indexNowFileId, null);
    } finally {
      await close();
    }
  });

  it("splits a large submission and reports how many URLs were already accepted", async () => {
    const urls = Array.from({ length: 10_001 }, (_, index) => `https://www.example.com/p/${index}`);
    const bodies: { urlList: string[] }[] = [];
    let attempt = 0;
    const limited = await postIndexNow({
      host: "www.example.com",
      key,
      path: `/${key}.txt`,
      urls,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        assert.ok(init?.signal);
        attempt += 1;
        return new Response(null, { status: attempt === 1 ? 202 : 429 });
      },
    });
    assert.deepEqual(limited, { outcome: "failed", reason: "rate_limit", urlCount: 10_000 });
    assert.deepEqual(bodies.map((body) => body.urlList.length), [10_000, 1]);
    const rejected = await postIndexNow({
      host: "www.example.com",
      key,
      path: `/${key}.txt`,
      urls: ["https://www.example.com/a"],
      fetch: async () => new Response(null, { status: 422 }),
    });
    assert.deepEqual(rejected, { outcome: "failed", reason: "rejected", urlCount: 0 });
    const unavailable = await postIndexNow({
      host: "www.example.com",
      key,
      path: `/${key}.txt`,
      urls: ["https://www.example.com/a"],
      fetch: async () => { throw new Error("offline"); },
    });
    assert.deepEqual(unavailable, { outcome: "failed", reason: "unavailable", urlCount: 0 });
  });
});
