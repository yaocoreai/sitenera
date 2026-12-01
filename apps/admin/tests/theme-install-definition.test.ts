import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import test from "node:test";
import { appCms } from "@service/app/cms.ts";
import { assertInstallableTheme, type ThemeInstallDefinition } from "@service/features/cms/sync/service.ts";
import { installValidator } from "@service/features/install/validator.ts";
import manifest from "@theme/manifest.ts";

void appCms;

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

test("install preserves object items, slider ranges, and point schemas", async () => {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: {
      alias: [
        { find: "@admin/common/i18n", replacement: fileURLToPath(new URL("../src/common/i18n/node.ts", import.meta.url)) },
        { find: "@admin", replacement: adminRoot },
      ],
    },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
  });
  try {
    const theme = await server.ssrLoadModule("/features/cms/sync/lib/theme-definition.ts") as {
      parseThemeInstallDefinition: (value: unknown) => ThemeInstallDefinition;
    };
    const definition = theme.parseThemeInstallDefinition({ ...manifest, templateSeeds: manifest.templates });
    const page = definition.modules?.find((module) => module.key === "page");
    assert.equal(page?.templateKey, "page.default");
    assert.equal(page?.entryProperties?.find((property) => property.key === "title")?.locale, true);
    assert.doesNotThrow(() => assertInstallableTheme(definition));
    const fieldDefinitions = theme.parseThemeInstallDefinition({
      modules: [{
        key: "page",
        name: "Page",
        entryProperties: [
          { key: "opacity", label: "Opacity", type: "slider", min: 0, max: 100, step: 5, unit: "%" },
          { key: "list", label: "List", type: "array", items: { type: "object", fields: [] } },
        ],
      }],
    });
    const [opacity, list] = fieldDefinitions.modules?.[0]?.entryProperties ?? [];
    assert.deepEqual(list?.items, { type: "object", fields: [] });
    assert.equal(opacity?.min, 0);
    assert.equal(opacity?.max, 100);
    assert.equal(opacity?.step, 5);
    assert.equal(opacity?.unit, "%");

    const area = "12:7";
    const point = { type: "point", area };
    const position = { key: "position", label: "Position", ...point, default: { x: 0, y: 42.5 } };
    const positions = {
      key: "positions", label: "Positions", type: "points", area, required: true, minItems: 2, maxItems: 5,
      default: [{ x: 0, y: 50 }, { x: 100, y: 50 }],
    };
    const nested = {
      key: "nested",
      label: "Nested",
      type: "array",
      items: { type: "points", area: ".5 / 1.25", maxItems: 0 },
      default: [[]],
    };
    const object = {
      key: "object",
      label: "Object",
      type: "object",
      fields: [{ ...positions, required: false, minItems: 0, maxItems: 0, default: [] }],
      default: { positions: [] },
    };
    const properties = [position, positions, nested, object];
    const map = theme.parseThemeInstallDefinition({
      site: { properties },
    });
    const setup = installValidator.setup.parse({
      account: "admin", name: "Admin", password: "password123", siteName: "Map",
      defaultLocale: "en", defaultCurrency: "usd", theme: JSON.parse(JSON.stringify(map)),
    });
    assert.deepEqual(setup.theme?.site?.properties, properties);
    assert.ok(setup.theme);
    assert.doesNotThrow(() => assertInstallableTheme(setup.theme!));
  } finally {
    await server.close();
  }
});
