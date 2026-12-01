import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { compileModelFields } from "@service/features/cms/entry/model-fields.ts";
import { encodeFixedInput } from "@service/features/cms/entry/fixed-input.ts";
import { decodeFixedValue } from "@service/features/cms/entry/fixed-codec.ts";
import { cmsFieldType } from "@service/features/cms/type-registry.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Translation, TranslationRecord } from "@service/common/translation/contracts.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { domainValidator } from "@service/features/cms/domain/validator.ts";
import {
  CmsSiteConflictError,
  createCmsSiteService,
} from "@service/features/cms/site/service.ts";

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-ref-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function translation(items: readonly TranslationRecord[]): Translation {
  return {
    async list(query) {
      const matched = query.key ? items.filter((item) => item.key === query.key) : items;
      return { items: matched, total: matched.length, page: 1, pageSize: 100, pageCount: matched.length ? 1 : 0 };
    },
    async get() {
      return undefined;
    },
    async getMany(keys) {
      return keys.map(() => undefined);
    },
    async readCachedCurrent(keys) {
      return keys.map(() => undefined);
    },
    async put() {
      throw new Error("unused");
    },
    async delete() {
      return false;
    },
    async deletePrefix() {
      return 0;
    },
    async submitGuarded() { throw new Error("unused"); },
    async submitIfMissing() { throw new Error("unused"); },
    async submit() {},
    async retry() { throw new Error("unused"); },
    async getManyWithSource(keys) { return keys.map(() => undefined); },
    async clear() {},
    async setGroupLocales() {
      return { added: [], removed: [] };
    },
    async progress() {
      return { declared: { sources: 0, targets: 0, translated: 0, expired: 0, untranslated: 0 }, undeclaredSources: 0, groups: [] };
    },
    async listSources() {
      return { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 };
    },
    async readSource() {
      return undefined;
    },
  };
}

describe("cms reference invariants", () => {
  it("preserves locale, domain, revision and single-site invariants", async () => {
    const { database, close } = await openDatabase();
    try {
      const service = createCmsSiteService(database);
      const created = await service.create({
        remark: "Primary site",
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "USD",
        domains: [{ host: "WWW.Example.com.", canonicalPolicy: "independent", defaultLocale: "en" }],
      });
      assert.equal(created.revision, 1);
      assert.equal(created.defaultCurrency, "usd");
      assert.deepEqual(created.supportedLocales, ["en", "zh-cn"]);
      assert.equal(created.domains[0]?.host, "www.example.com");
      const updated = await service.update(created.id, {
        expectedRevision: 1,
        remark: "Updated",
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
      });
      assert.ok(updated);
      assert.equal(updated.revision, 2);
      assert.equal(updated.remark, "Updated");
      assert.equal(updated.domains.length, 1);
      assert.equal(updated.domains[0]?.id, created.domains[0]?.id);
      await assert.rejects(
        () => service.update(created.id, { expectedRevision: 1, defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" }),
        CmsSiteConflictError,
      );
      assert.ok(await service.get(created.id));
      await assert.rejects(
        () => service.create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" }),
        /already exists/,
      );
      assert.ok(await service.get(created.id));
    } finally {
      await close();
    }
  });

  it("rejects bad domains and keeps consent across partial updates", async () => {
    const { database, close } = await openDatabase();
    try {
      const service = createCmsSiteService(database);
      await assert.rejects(
        () => service.create({
          defaultLocale: "en",
          supportedLocales: ["en"],
          defaultCurrency: "usd",
          domains: [{ host: "alias.example.com", canonicalPolicy: "alias" }],
        }),
        /redirectTo/,
      );
      const consent = {
        consentPolicy: { reference: "module.legal-pages", id: "consent" },
        cookiePolicy: { reference: "module.legal-pages", id: "cookies" },
        version: 1,
        maxAgeDays: 180,
      };
      const withTranslation = createCmsSiteService(database, () => translation([]));
      const created = await withTranslation.create({
        defaultLocale: "en",
        supportedLocales: ["en", "fr"],
        defaultCurrency: "usd",
        consent,
      });
      assert.deepEqual(created.consent, consent);
      const updated = await service.update(created.id, { expectedRevision: 1, remark: "Updated" });
      assert.deepEqual(updated?.consent, consent);
      const guarded = createCmsSiteService(database, () => translation([]));
      const consentUpdated = await guarded.update(created.id, {
        expectedRevision: 2,
        consent: { ...consent, version: 99, maxAgeDays: 365 },
      });
      assert.ok(consentUpdated);
      assert.equal((consentUpdated.consent as { version: number }).version, 2);
      assert.equal((consentUpdated.consent as { maxAgeDays: number }).maxAgeDays, 365);
      const unchanged = await guarded.update(created.id, {
        expectedRevision: 3,
        consent: { ...(consentUpdated.consent as object), version: 99 },
      });
      assert.ok(unchanged);
      assert.equal((unchanged.consent as { version: number }).version, 2);
      const dotted = await guarded.update(created.id, {
        expectedRevision: 4,
        consent: { ...consent, consentPolicy: { reference: "module.article.list", id: "consent" } },
      });
      assert.ok(dotted);
      assert.equal((dotted.consent as { consentPolicy: { reference: string } }).consentPolicy.reference, "module.article.list");
      await assert.rejects(
        () => guarded.update(created.id, {
          expectedRevision: 5,
          consent: { ...consent, consentPolicy: { reference: "module.2fa", id: "consent" } },
        }),
        /Invalid consent\.consentPolicy\.reference/,
      );
    } finally {
      await close();
    }
  });

  it("stops a site at 100 domains", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const domains = createCmsDomainService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      for (let index = 0; index < 100; index += 1) {
        await domains.create(site.id, {
          host: `h${index}.example`,
          canonicalPolicy: "independent",
        });
      }
      await assert.rejects(
        () => domains.create(site.id, { host: "overflow.example", canonicalPolicy: "independent" }),
        /at most 100/,
      );
      assert.equal((await domains.list(site.id, { offset: 0, limit: 1 })).total, 100);
    } finally {
      await close();
    }
  });

  it("accepts the admin domain http payloads", () => {
    const siteId = "00000000-0000-4000-8000-000000000001";
    const domainId = "00000000-0000-4000-8000-000000000002";
    assert.deepEqual(
      domainValidator.list.parse({
        siteId: [siteId],
        page: ["1"],
        pageSize: ["10"],
      }),
      { siteId, page: 1, pageSize: 10 },
    );
    assert.deepEqual(
      domainValidator.list.parse({
        siteId: [siteId],
        page: ["2"],
        pageSize: ["10"],
        keyword: [" Example "],
        canonicalPolicy: ["independent"],
      }),
      {
        siteId,
        page: 2,
        pageSize: 10,
        keyword: "Example",
        canonicalPolicy: "independent",
      },
    );
    const created = domainValidator.create.parse({
      siteId,
      host: " www.example.com ",
      defaultLocale: null,
      canonicalPolicy: "independent",
      redirectTo: null,
      redirectStatusCode: null,
    });
    assert.equal(created.host, "www.example.com");
    assert.equal(created.defaultLocale, null);
    assert.equal(created.redirectTo, null);
    assert.equal(created.redirectStatusCode, null);
    const updated = domainValidator.update.parse({
      domainId,
      expectedRevision: 2,
      host: "alias.example.com",
      defaultLocale: "zh-cn",
      canonicalPolicy: "alias",
      redirectTo: " https://www.example.com/docs ",
      redirectStatusCode: 301,
    });
    assert.equal(updated.redirectTo, "https://www.example.com/docs");
    assert.equal(updated.redirectStatusCode, 301);
    assert.deepEqual(domainValidator.delete.parse({ domainId, expectedRevision: 3 }), {
      domainId,
      expectedRevision: 3,
    });
  });

  it("creates, filters and protects domains", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const domains = createCmsDomainService(database);
      const site = await sites.create({ defaultLocale: "en", supportedLocales: ["en", "zh-cn"], defaultCurrency: "usd" });
      const created = await domains.create(site.id, {
        host: " WWW.Example.com. ",
        canonicalPolicy: "independent",
        defaultLocale: "zh-cn",
      });
      assert.equal(created.host, "www.example.com");
      assert.equal(created.defaultLocale, "zh-cn");
      assert.equal(created.redirectTo, null);
      assert.equal((await sites.get(site.id))?.domains[0]?.id, created.id);
      const extra = await domains.create(site.id, { host: "www.example.org", canonicalPolicy: "independent" });
      const alias = await domains.update(created.id, {
        expectedRevision: created.revision,
        canonicalPolicy: "alias",
        redirectTo: "https://canonical.example.com",
        redirectStatusCode: 301,
      });
      assert.equal(alias.redirectStatusCode, 301);
      const independent = await domains.update(alias.id, {
        expectedRevision: alias.revision,
        canonicalPolicy: "independent",
        defaultLocale: null,
      });
      assert.equal(independent.redirectTo, null);
      assert.equal(independent.defaultLocale, null);
      await assert.rejects(
        () => domains.update(independent.id, { expectedRevision: 1, host: "other.example" }),
        CmsConflictError,
      );
      assert.deepEqual(await domains.delete(independent.id, independent.revision), { id: independent.id, deleted: true });
      assert.equal((await sites.get(site.id))?.domains[0]?.id, extra.id);
      await assert.rejects(
        () => domains.create(site.id, { host: "https://bad.example", canonicalPolicy: "independent" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => domains.create(site.id, { host: "loop.example", canonicalPolicy: "alias", redirectTo: "https://loop.example/path", redirectStatusCode: 302 }),
        /same host/,
      );
      await assert.rejects(
        () => domains.create(site.id, { host: "break.example", canonicalPolicy: "alias", redirectTo: "https://other.example/\r\nSet-Cookie: a=1", redirectStatusCode: 302 }),
        CmsValidationError,
      );
      await assert.rejects(() => domains.delete(crypto.randomUUID(), 1), CmsNotFoundError);
      assert.equal((await domains.list(site.id, { offset: 0, limit: 20, keyword: "example.org" })).total, 1);
      assert.equal((await domains.list(site.id, { offset: 0, limit: 20, keyword: "%" })).total, 0);
      assert.equal((await domains.list(site.id, { offset: 0, limit: 20, keyword: "_" })).total, 0);
      const adminPayload = {
        host: "Admin.Example.net.",
        defaultLocale: null,
        canonicalPolicy: "independent" as const,
        redirectTo: null,
        redirectStatusCode: null,
      };
      const fromAdmin = await domains.create(site.id, { siteId: site.id, ...adminPayload });
      assert.equal(fromAdmin.host, "admin.example.net");
      assert.equal(fromAdmin.defaultLocale, null);
      assert.equal(fromAdmin.redirectTo, null);
      assert.equal(fromAdmin.redirectStatusCode, null);
      const adminAlias = await domains.update(fromAdmin.id, {
        domainId: fromAdmin.id,
        expectedRevision: fromAdmin.revision,
        host: fromAdmin.host,
        defaultLocale: "en",
        canonicalPolicy: "alias",
        redirectTo: "https://www.example.org/docs",
        redirectStatusCode: 302,
      });
      assert.equal(adminAlias.canonicalPolicy, "alias");
      assert.equal(adminAlias.defaultLocale, "en");
      assert.equal(adminAlias.redirectStatusCode, 302);
      assert.equal((await domains.list(site.id, { offset: 0, limit: 20, canonicalPolicy: "alias", keyword: "admin.example.net" })).total, 1);
      const kept = await domains.create(site.id, {
        host: "alias.example.com",
        canonicalPolicy: "alias",
        redirectTo: "https://www.example.org",
        redirectStatusCode: 302,
      });
      await assert.rejects(() => domains.delete(extra.id, extra.revision), /last independent CMS domain cannot be deleted/);
      assert.deepEqual(await domains.delete(kept.id, kept.revision), { id: kept.id, deleted: true });
    } finally {
      await close();
    }
  });

  it("keeps 301 recovery pointed at another independent domain", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "new.example", canonicalPolicy: "independent" }],
      });
      const domains = createCmsDomainService(database);
      const redirectTo = "https://new.example/ja-jp${path}";
      const old = await domains.create(site.id, { host: "old.example", canonicalPolicy: "alias", redirectStatusCode: 302, redirectTo });
      const recover = { canonicalPolicy: "independent", recoveryEnabled: true };
      await assert.rejects(() => domains.update(old.id, { ...recover, expectedRevision: old.revision }), /saved 301/);
      const other = await domains.create(site.id, { host: "second.example", canonicalPolicy: "alias", redirectTo: "https://old.example", redirectStatusCode: 302 });
      await assert.rejects(() => domains.update(old.id, { expectedRevision: old.revision, redirectTo: "https://second.example" }), /cycle/);
      await domains.delete(other.id, other.revision);
      const conflict = await domains.create(site.id, { host: "locale.example", canonicalPolicy: "alias", redirectTo: "https://new.example/en${path}", redirectStatusCode: 301 });
      await assert.rejects(() => domains.update(conflict.id, { expectedRevision: conflict.revision, ...recover }), /target locale/);
      const permanent = await domains.update(old.id, { expectedRevision: old.revision, redirectStatusCode: 301 });
      await assert.rejects(() => domains.update(old.id, { ...recover, expectedRevision: permanent.revision, redirectTo: "https://new.example" }), /retain/);
      const linked = await domains.update(old.id, { ...recover, expectedRevision: permanent.revision });
      assert.equal(linked.redirectTo, redirectTo);
      assert.equal(linked.recoveryEnabled, true);
      const target = (await domains.list(site.id, { offset: 0, limit: 10 })).items.find((item) => item.host === "new.example");
      assert.ok(target);
      const renamed = await domains.update(target.id, { expectedRevision: target.revision, host: "moved.example" });
      assert.equal(renamed.host, "moved.example");
      const followed = await domains.get(linked.id);
      assert.equal(followed?.redirectTo, "https://moved.example/ja-jp${path}");
      const alias = await domains.create(site.id, {
        host: "alias.example",
        canonicalPolicy: "alias",
        redirectTo: "https://moved.example",
        redirectStatusCode: 302,
      });
      await domains.delete(alias.id, alias.revision);
      const current = await domains.get(renamed.id);
      assert.ok(current);
      await domains.delete(current.id, current.revision);
      assert.equal((await domains.get(linked.id))?.recoveryEnabled, false);
    } finally {
      await close();
    }
  });

  it("round-trips typed fields through entity columns and validates filter capabilities", () => {
    const schema = compileModelFields("product", [{ key: "price", type: "price" }, { key: "code", type: "code" }]);
    const code = { language: "plaintext", content: "source" };
    const columns = encodeFixedInput(schema, { price: 12.34, code });
    assert.equal(columns.price, 1234);
    assert.equal(decodeFixedValue(schema.fields[0]!, columns.price), 12.34);
    assert.deepEqual(decodeFixedValue(schema.fields[1]!, columns.code), code);
    assert.throws(() => encodeFixedInput(schema, { price: 12.345 }));
    assert.throws(() => encodeFixedInput(schema, { code: "source" }));
    assert.deepEqual(cmsFieldType("image").operators, ["eq", "ne", "in", "notIn", "exists"]);
  });
});
