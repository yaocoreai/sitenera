import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsRedirectService } from "@service/features/cms/redirect/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-redirect-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...analyticsTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function createSite(
  database: ReturnType<typeof createSqliteDatabase>,
  host = "www.example.com",
) {
  return createCmsSiteService(database).create({
    defaultLocale: "en",
    supportedLocales: ["en", "zh-cn"],
    defaultCurrency: "usd",
    domains: [{ host, canonicalPolicy: "independent" }],
  });
}

describe("cms route redirects", () => {
  it("creates, lists, updates, and resolves scoped redirects", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createSite(database);
      const redirects = createCmsRedirectService(database);
      const created = await redirects.create(site.id, {
        host: "WWW.Example.com.",
        fromPath: "oldpath/",
        toPath: "/newpath",
        remark: "Launch move",
        statusCode: 301,
      });
      assert.equal(created.host, "www.example.com");
      assert.equal(created.fromPath, "/oldpath");
      assert.equal(created.toPath, "/newpath");
      assert.equal(created.statusCode, 301);
      assert.equal(created.revision, 1);

      const global = await redirects.create(site.id, {
        fromPath: "/oldpath",
        toPath: "/global",
      });
      assert.equal(global.host, null);
      assert.equal(global.statusCode, 302);

      const listed = await redirects.list(site.id, {
        offset: 0,
        limit: 20,
        fromPath: "/oldpath/",
      });
      assert.equal(listed.total, 2);
      assert.deepEqual(listed.items.map((item) => item.id), [created.id, global.id].sort());

      const scoped = await redirects.list(site.id, {
        offset: 0,
        limit: 20,
        host: "www.example.com",
      });
      assert.deepEqual(scoped.items.map((item) => item.id), [created.id]);

      const resolved = await redirects.resolve(site.id, "/oldpath", "www.example.com");
      assert.equal(resolved?.id, created.id);
      const fallback = await redirects.resolve(site.id, "/oldpath", "other.example.com");
      assert.equal(fallback?.id, global.id);
      assert.equal(await redirects.resolve(site.id, "/ss/oldpath", "www.example.com"), undefined);
      assert.equal(await redirects.resolve(site.id, "/ss-ss/oldpath", "www.example.com"), undefined);

      const updated = await redirects.update(created.id, {
        expectedRevision: 1,
        remark: "",
      });
      assert.equal(updated.remark, null);
      assert.equal(updated.revision, 2);
      assert.equal((await redirects.resolve(site.id, "/oldpath", "www.example.com"))?.id, created.id);
      assert.equal((await redirects.resolve(site.id, "/oldpath", "other.example.com"))?.id, global.id);

      await assert.rejects(
        () => redirects.update(created.id, { expectedRevision: 1, toPath: "/elsewhere" }),
        CmsConflictError,
      );
      assert.deepEqual(await redirects.delete(created.id, 2), { id: created.id, deleted: true });
      assert.equal(await redirects.get(created.id), undefined);
      await assert.rejects(
        () => redirects.delete(created.id, 2),
        (error: unknown) => error instanceof CmsNotFoundError && error.message === "CMS route redirect not found",
      );
    } finally {
      await close();
    }
  });

  it("rejects duplicates, loops, deep chains, and invalid values", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createSite(database);
      const redirects = createCmsRedirectService(database);
      await redirects.create(site.id, { fromPath: "/a", toPath: "/b" });
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/a/", toPath: "/c" }),
        CmsConflictError,
      );
      await redirects.create(site.id, { host: "www.example.com", fromPath: "/a", toPath: "/host" });
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/same", toPath: "same" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/a", toPath: "/b", host: "not a host" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/oldsite", toPath: "/\\evil.com" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/oldbreak", toPath: "/new\r\nSet-Cookie: a=1" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/about", toPath: "/\u4e0b\u4e00\u6b65" }),
        CmsValidationError,
      );
      const nested = await redirects.create(site.id, { fromPath: "xxx/dadfsd/sf.txt", toPath: "/yyy/other/file2.html" });
      assert.equal(nested.fromPath, "/xxx/dadfsd/sf.txt");
      assert.equal(nested.toPath, "/yyy/other/file2.html");
      const directLocalePath = await redirects.create(site.id, { fromPath: "/en/dadfsd/sf.txt", toPath: "/next2" });
      assert.equal(directLocalePath.fromPath, "/en/dadfsd/sf.txt");
      assert.equal(directLocalePath.toPath, "/next2");
      const hyphenated = await redirects.create(site.id, { fromPath: "/aa-aa/dsfsd/fdsf", toPath: "/fsdfsf" });
      assert.equal(hyphenated.fromPath, "/aa-aa/dsfsd/fdsf");
      assert.equal(hyphenated.toPath, "/fsdfsf");
      const anchored = await redirects.create(site.id, { fromPath: "/plant/my", toPath: "/plants#malaysiaplant" });
      assert.equal(anchored.toPath, "/plants#malaysiaplant");
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/plant/vn", toPath: "/plants?region=my" }),
        CmsValidationError,
      );
      assert.equal((await redirects.resolve(site.id, "/aa-aa/dsfsd/fdsf", "www.example.com"))?.id, hyphenated.id);
      assert.equal(await redirects.resolve(site.id, "/ss/aa-aa/dsfsd/fdsf", "www.example.com"), undefined);
      const rootRedirect = await redirects.create(site.id, { fromPath: "/", toPath: "/home-target" });
      const shortRedirect = await redirects.create(site.id, { fromPath: "/ss", toPath: "/short-target" });
      const longRedirect = await redirects.create(site.id, { fromPath: "/ss-ss", toPath: "/long-target" });
      assert.equal((await redirects.resolve(site.id, "/", "www.example.com"))?.id, rootRedirect.id);
      assert.equal((await redirects.resolve(site.id, "/ss", "www.example.com"))?.id, shortRedirect.id);
      assert.equal((await redirects.resolve(site.id, "/ss-ss", "www.example.com"))?.id, longRedirect.id);
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/old_path", toPath: "/newpath2" }),
        CmsValidationError,
      );
      assert.equal(await redirects.resolve(site.id, "/old_path", "www.example.com"), undefined);
      await assert.rejects(
        () => redirects.create(site.id, { fromPath: `/${"a".repeat(686)}`, toPath: "/next" }),
        CmsValidationError,
      );

      await assert.rejects(
        () => redirects.create(site.id, { fromPath: "/b", toPath: "/a" }),
        /loop/,
      );

      const chain = ["/1", "/2", "/3", "/4", "/5", "/6"];
      for (let index = chain.length - 2; index >= 0; index -= 1) {
        await redirects.create(site.id, { host: "www.example.com", fromPath: chain[index], toPath: chain[index + 1] });
      }
      await assert.rejects(
        () => redirects.create(site.id, { host: "www.example.com", fromPath: "/0", toPath: "/1" }),
        /max redirect depth/,
      );

      const legacyId = crypto.randomUUID();
      const legacyNow = new Date().toISOString();
      await database
        .prepare(
          "insert into cms_route_redirects (id, host, from_path, to_path, status_code, remark, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
        )
        .bind(legacyId, null, "/old_path", "/new_path", 302, "legacy", "active", legacyNow, legacyNow)
        .run();
      const keptLegacy = await redirects.update(legacyId, { expectedRevision: 1, remark: "still here" });
      assert.equal(keptLegacy.fromPath, "/old_path");
      assert.equal(keptLegacy.toPath, "/new_path");
      assert.equal(keptLegacy.remark, "still here");
      const anchorId = crypto.randomUUID();
      await database
        .prepare(
          "insert into cms_route_redirects (id, host, from_path, to_path, status_code, remark, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
        )
        .bind(anchorId, null, "/plant/cn", "/plants#chinaplant", 302, "anchor", "active", legacyNow, legacyNow)
        .run();
      const keptAnchor = await redirects.update(anchorId, { expectedRevision: 1, statusCode: 302, fromPath: "/plant/cn", toPath: "/plants#chinaplant" });
      assert.equal(keptAnchor.toPath, "/plants#chinaplant");
      await assert.rejects(
        () => redirects.update(legacyId, { expectedRevision: keptLegacy.revision, toPath: "/also_old" }),
        CmsValidationError,
      );
    } finally {
      await close();
    }
  });

  it("keeps redirects when updating the singleton site", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const first = await createSite(database, "first.example.com");
      const redirects = createCmsRedirectService(database);
      const redirect = await redirects.create(first.id, { fromPath: "/gone", toPath: "/next" });
      await sites.update(first.id, { expectedRevision: first.revision, remark: "Updated site" });
      assert.ok(await redirects.get(redirect.id));
      assert.ok(await sites.get(first.id));
      assert.equal((await redirects.list(first.id, { offset: 0, limit: 20 })).total, 1);
    } finally {
      await close();
    }
  });
});
