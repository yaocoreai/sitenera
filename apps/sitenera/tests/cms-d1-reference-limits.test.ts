import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { appCms } from "@service/app/cms.ts";
import { moduleRef } from "@service/features/cms/entry/public-ref.ts";
import type { CmsRefContext } from "@service/features/cms/page/ref-type.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";


test("public module references stay within the D1 limit when a product links to many entries", async () => {
  void appCms;
  const directory = await mkdtemp(join(tmpdir(), "sitenera-module-ref-limit-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
  try {
    database.execute(`
      create table cms_modules (id text, key text, status text, fixed_schema_json text not null default '{}', properties_json text not null default '{}', name text, parent_key text, type text, visibility text, route_prefix text, default_template_key text, sort_order integer);
      create table cms_pages (id text, content_json text, route_path text);
    `);
    const moduleId = crypto.randomUUID();
    await database.prepare("insert into cms_modules (id, key, status, name, type, visibility, route_prefix, sort_order) values (?, 'product', 'active', 'Products', 'model', 'public', '/product', 0)").bind(moduleId).run();
    await installEntityFixture(database, moduleId, { key: "product" });
    const ids = Array.from({ length: 121 }, () => crypto.randomUUID());
    for (const [index, id] of ids.entries()) {
      const pageId = index === 0 || index === ids.length - 1 ? crypto.randomUUID() : null;
      if (pageId) await database.prepare("insert into cms_pages (id,route_path) values (?,?)").bind(pageId, `/product-${index}`).run();
      await database.prepare("insert into cms_entry_product (id,module_id,page_id,status,created_at,updated_at) values (?,?,?,'active','now','now')")
        .bind(id, moduleId, pageId).run();
    }
    const limited = withD1ParameterLimit(database);
    let activeEntryReads = 0;
    let peakEntryReads = 0;
    const entryKeys: string[] = [];
    const writtenEntryKeys: string[] = [];
    let activeEntryWrites = 0;
    let peakEntryWrites = 0;
    const cache = {
      async get(key: string) {
        if (key.startsWith("entry:")) {
          entryKeys.push(key);
          peakEntryReads = Math.max(peakEntryReads, ++activeEntryReads);
          await Promise.resolve();
          activeEntryReads--;
        }
        return null;
      },
      async put(key: string) {
        if (!key.startsWith("entry:")) return;
        writtenEntryKeys.push(key);
        peakEntryWrites = Math.max(peakEntryWrites, ++activeEntryWrites);
        await Promise.resolve();
        activeEntryWrites--;
      },
      async delete() {},
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async list() { return []; },
    };
    const ctx = {
      cache,
      database: limited,
      siteId: "site",
      locale: "en",
      host: { siteId: "site", defaultLocale: "en", supportedLocales: ["en"] },
      embeds: appCms.types.embeds,
      matches: appCms.types.matches,
      async readCache() { return undefined; },
      async writeCache() {},
    } satisfies CmsRefContext;
    const resolved = await moduleRef.resolve(ctx, ids.map((id) => ({ reference: "module.product", id })));
    assert.deepEqual(resolved.map((ref) => ref.id), ids);
    assert.deepEqual(
      resolved.flatMap(({ record }) => record && typeof record === "object" && "path" in record ? [record.path] : []),
      ["/product-0", "/product-120"],
    );
    assert.deepEqual(entryKeys, ids.map((id) => `entry:${id}`));
    assert.equal(peakEntryReads, 20);
    assert.deepEqual(writtenEntryKeys.toSorted(), entryKeys.toSorted());
    assert.equal(peakEntryWrites, 12);
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});
