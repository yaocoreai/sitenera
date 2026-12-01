import { installEntityFixture } from "./cms-entity-fixture.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { registerServiceRuntime } from "@platform/service/runtime-port.ts";
import { mockPage } from "@sitenera/demo/mock";
import { useSection } from "@platform/theme/use.ts";
import { applyThemeInstall } from "@service/features/cms/sync/service.ts";
import { copyEntry, deleteEntry, updateEntry } from "@service/features/cms/entry/controller.ts";
import { publishEntryLists } from "@service/features/cms/entry/list-publication.ts";
import { saveFixedValues } from "@service/features/cms/field/controller.ts";

test("rebinding or removing a declared category list resets its ranks while unchanged lists keep theirs", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const definitions = (field?: string) => ({ modules: [
      { key: "taxonomy", name: "Taxonomy", kind: "model" as const },
      { key: "story", name: "Story", kind: "model" as const,
        entryProperties: ["collections", "topics", "series"].map((key) => ({ key, label: key, type: "modules", reference: "taxonomy" })),
        categoryLists: [...(field ? [{ key: "main", field }] : []), { key: "series", field: "series" }],
      },
    ] });
    await applyThemeInstall(database, site.id, definitions("collections"));
    const modules = (await createCmsModuleService(database).list(site.id, {})).items;
    const story = modules.find((module) => module.key === "story")!;
    const taxonomy = modules.find((module) => module.key === "taxonomy")!;
    const entries = createCmsEntryService(database);
    const root = await entries.create(taxonomy.id, {});
    const first = await entries.create(story.id, { sortOrder: 10 });
    const second = await entries.create(story.id, { sortOrder: 1 });
    const relation = [{ id: root.id, reference: "module.taxonomy" }];
    for (const entry of [first, second]) await saveFixedEntryValues(database, {
      entryId: entry.id, expectedRevision: entry.revision,
      values: { collections: relation, topics: relation, series: relation },
    });
    const scope = (listKey: string) => ({ listKey, categoryEntryId: root.id });
    const read = async (listKey: string) => (await entries.query(story.id, { categoryList: scope(listKey) })).items.map((item) => item.id);
    for (const key of ["main", "series"]) {
      assert.equal((await entries.reorder({
        moduleId: story.id, categoryList: scope(key), entryId: second.id, direction: "desc", afterEntryId: first.id,
      })).saved, true);
    }
    const table = () => database.prepare("select rootpage from sqlite_master where name='cms_entry_story'").first();
    const before = await table();
    await applyThemeInstall(database, site.id, definitions("topics"));
    assert.deepEqual(await table(), before);
    assert.deepEqual(await read("main"), [first.id, second.id]);
    assert.deepEqual(await read("series"), [second.id, first.id]);
    await applyThemeInstall(database, site.id, definitions("collections"));
    assert.deepEqual(await read("main"), [first.id, second.id]);
    assert.equal((await entries.reorder({
      moduleId: story.id, categoryList: scope("main"), entryId: second.id, direction: "desc", afterEntryId: first.id,
    })).saved, true);
    await applyThemeInstall(database, site.id, definitions());
    await assert.rejects(() => read("main"), /category list/i);
    await applyThemeInstall(database, site.id, definitions("collections"));
    assert.deepEqual(await read("main"), [first.id, second.id]);
    assert.deepEqual(await read("series"), [second.id, first.id]);
    assert.deepEqual(await table(), before);
  } finally { database.close(); }
});
