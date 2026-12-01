import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { JsonValue } from "@platform/schema/index.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { AI } from "@service/common/ai/contracts.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { installEntityFixture, installSiteFieldsFixture } from "./cms-entity-fixture.ts";
import { saveSiteFields } from "@service/features/cms/site/fields.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { seoGenerateAgent } from "@service/features/cms/seo/agent.ts";
import { generatePageSeoLocales } from "@service/features/cms/seo/generate.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";

describe("cms seo generation", () => {
  it("returns copy for every supported language and does not save it", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
      });
      const modules = createCmsModuleService(database);
      const pages = await modules.create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
      await installEntityFixture(database, pages.id, { key: pages.key, entryProperties: [{ key: "title", type: "text", locale: true }] });
      const entry = await createCmsEntryService(database).create(pages.id, {
        page: { routeKey: "/harbor", templateKey: "page", remark: "Night watch" },
      });
      assert.ok(entry.page);
      const config = await installSiteFieldsFixture(database, [{ key: "title", type: "text" }]);
      await saveSiteFields(database, { expectedRevision: config.version, values: { title: "North Harbor" } });
      await database.prepare("update cms_entry_page set field_title=? where id=?").bind("Harbor light", entry.id).run();
      const translation = { async getManyWithSource(keys: readonly string[]) {
        return keys.map(() => ({ source: { version: 1, source: { title: "Harbor light" } }, record: { sourceVersion: 1, value: { title: "\u6e2f\u53e3\u706f\u5854" } } }));
      } };
      await createCmsSeoService(database).saveLocale(entry.page.id, {
        locale: "en",
        title: "Kept",
        description: null,
        keywords: null,
        image: null,
        noindex: false,
      });
      const calls: string[] = [];
      const generated = await generatePageSeoLocales(database, aiOf(calls, (prompt) => {
        const body = JSON.parse(prompt) as { locales: string[] };
        return {
          locales: body.locales.map((locale) => ({
            locale: locale.toUpperCase(),
            title: `Title ${locale}`,
            description: "  hello   world  ",
            keywords: " a, b ",
          })),
        };
      }), { pageId: entry.page.id }, translation as never);
      const prompt = JSON.parse(calls[0] ?? "") as {
        locales: string[];
        page: {
          routePath: string;
          remark: string;
          fields: { site: { title: string }; entry: { title: string } };
          localeFields: { "zh-cn": { title: string } };
        };
      };
      assert.deepEqual(prompt.locales, ["en", "zh-cn"]);
      assert.equal(prompt.page.routePath, "/harbor");
      assert.equal(prompt.page.remark, "Night watch");
      assert.equal(prompt.page.fields.site.title, "North Harbor");
      assert.equal(prompt.page.fields.entry.title, "Harbor light");
      assert.equal(prompt.page.localeFields["zh-cn"].title, "\u6e2f\u53e3\u706f\u5854");
      assert.deepEqual(generated.locales, [
        { locale: "en", title: "Title en", description: "hello world", keywords: "a, b" },
        { locale: "zh-cn", title: "Title zh-cn", description: "hello world", keywords: "a, b" },
      ]);
      assert.equal(
        (await database.prepare("select title from cms_seo_locales where page_id = ? and locale = ?").bind(entry.page.id, "en").first<{ title: string }>())?.title,
        "Kept",
      );
      assert.equal(
        (await database.prepare("select count(*) as count from cms_seo_locales where locale = ?").bind("zh-cn").first<{ count: number }>())?.count,
        0,
      );

      const sibling = await createCmsEntryService(database).create(pages.id, {
        page: { routeKey: "/coast", templateKey: "page" },
      });
      await createCmsSeoService(database).saveLocale(sibling.page!.id, {
        locale: "en", title: "Coast guide", description: null, keywords: null, image: null, noindex: false,
      });
      const compared: string[] = [];
      const unique = await generatePageSeoLocales(database, aiOf(compared, prompt => {
        assert.equal(JSON.parse(prompt).comparisonPages[0].title, "Coast guide");
        return { locales: [{ locale: "en", title: compared.length === 1 ? "Coast guide" : "Harbor light",
          description: "Night watch", keywords: "" }] };
      }), { pageId: entry.page.id, locales: ["en"] });
      assert.equal(compared.length, 2);
      assert.equal(unique.locales[0]?.title, "Harbor light");

      const clipped = await generatePageSeoLocales(database, aiOf(calls, () => ({
        locales: [{ locale: "en", title: "x".repeat(600), description: "", keywords: "" }],
      })), { pageId: entry.page.id, locales: ["EN"] });
      assert.equal(clipped.locales[0]?.title.length, 512);
      assert.equal(
        (await database.prepare("select title from cms_seo_locales where page_id = ?").bind(entry.page.id).first<{ title: string }>())?.title,
        "Kept",
      );

      const pageId = entry.page.id;
      await assert.rejects(
        () => generatePageSeoLocales(database, aiOf(calls, () => ({ locales: [{ locale: "en", title: "Only", description: "", keywords: "" }] })), {
          pageId,
        }),
        /every language/,
      );
      await assert.rejects(
        () => generatePageSeoLocales(database, aiOf(calls, () => ({ locales: [] })), {
          pageId,
          locales: ["fr"],
        }),
        /supported/,
      );
      assert.equal(calls.length, 3);
    } finally {
      await close();
    }
  });
});

function aiOf(calls: string[], reply: (prompt: string) => JsonValue): Pick<AI, "run"> {
  return {
    async run(input) {
      const prompt = input.prompt ?? "";
      calls.push(prompt);
      assert.equal(input.agent, seoGenerateAgent);
      return {
        text: prompt,
        json: reply(prompt),
        model: "test",
        finishReason: "stop",
        usage: {},
        steps: [],
      };
    },
  };
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-seo-generate-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, ...configTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
