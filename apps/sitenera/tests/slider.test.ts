import { cmsSliderRange, isCmsSliderValue } from "@service/features/cms/contract/slider.ts";
import { listAdminDefinitions } from "@service/features/cms/field/fixed-definitions.ts";
import { parseThemeInstallDefinition } from "@service/features/cms/sync/setting.ts";
import { themePropertySchema } from "@service/features/cms/sync/property-schema.ts";
import { cmsValueBehavior } from "@service/features/cms/value/behavior.ts";
import { validateValueTypeShape, validateValueTypeValue } from "@service/features/cms/value/types.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { s } from "@platform/schema/index.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { appCms } from "@service/app/cms.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";

void appCms;

test("slider range defaults to 0 through 100 by 1 and keeps the max on a step", () => {
  assert.deepEqual(cmsSliderRange({}), { min: 0, max: 100, step: 1 });
  assert.equal(cmsSliderRange({ min: 0, max: 10, step: 3 }), undefined);
  assert.equal(cmsSliderRange({ min: 0, step: 0.1 })?.max, 100);
  const tenths = cmsSliderRange({ min: 0, max: 1, step: 0.1 });
  assert.ok(tenths);
  assert.equal(isCmsSliderValue(0.3, tenths), true);
  assert.equal(isCmsSliderValue(0.31, tenths), false);
});

test("slider fields publish their range and accept an aligned number", () => {
  assert.equal(cmsValueBehavior("slider")?.hasSchema, true);
  const slider = { type: "slider", min: 0, max: 100, step: 5, unit: "%" };
  validateValueTypeShape(slider, "opacity");
  assert.equal(validateValueTypeValue(slider, 40), true);
  assert.equal(validateValueTypeValue(slider, 41), false);
  assert.equal(validateValueTypeValue(slider, 100), true);
  assert.equal(validateValueTypeValue({ type: "slider" }, 100), true);
  assert.equal(validateValueTypeValue({ type: "slider" }, 100.5), false);
  assert.throws(() => validateValueTypeShape({ type: "slider", min: 0, max: 10, step: 3 }, "opacity"), /Invalid slider range/);
  assert.throws(() => validateValueTypeShape({ type: "slider", unit: " " }, "opacity"), /Invalid slider unit/);
  assert.throws(() => validateValueTypeShape({ type: "number", min: 0 }, "count"), /Only slider value types can declare a range/);
});

test("theme install keeps a slider range on an entry field", () => {
  const definition = parseThemeInstallDefinition({
    modules: [{
      key: "page",
      name: "Page",
      entryProperties: [{ key: "opacity", label: "Opacity", type: "slider", min: 0, max: 100, step: 5, unit: "%" }],
    }],
  });
  const opacity = definition.modules?.[0]?.entryProperties?.[0];
  assert.equal(opacity?.min, 0);
  assert.equal(opacity?.max, 100);
  assert.equal(opacity?.step, 5);
  assert.equal(opacity?.unit, "%");
});

test("admin field list publishes a slider range and leaves a number without one", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-slider-definitions-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "model" });
    await installEntityFixture(database, module.id, {
      key: "page",
      entryProperties: [
        { key: "opacity", label: "Opacity", type: "slider", min: 0, max: 100, step: 5, unit: "%" },
        { key: "count", label: "Count", type: "number" },
      ],
    });
    const listed = await listAdminDefinitions(database, { ownerType: "siteModule", ownerId: module.id, offset: 0, limit: 20 });
    const opacity = listed.items.find((item) => item.key === "opacity" && item.targetType === "siteModuleEntry");
    const count = listed.items.find((item) => item.key === "count" && item.targetType === "siteModuleEntry");
    assert.deepEqual(opacity?.validation, { key: "opacity", label: "Opacity", type: "slider", min: 0, max: 100, step: 5, unit: "%" });
    assert.equal(count?.validation, null);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("theme property schema keeps a slider range", () => {
  const parsed = themePropertySchema(s).parse({
    type: "slider",
    key: "opacity",
    label: "Opacity",
    min: 0,
    max: 100,
    step: 5,
    unit: "%",
  });
  assert.equal(parsed.type, "slider");
  assert.equal(parsed.min, 0);
  assert.equal(parsed.max, 100);
  assert.equal(parsed.step, 5);
  assert.equal(parsed.unit, "%");
});
