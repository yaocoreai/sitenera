import assert from "node:assert/strict";
import test from "node:test";
import { createThemeCatalog } from "@platform/theme/catalog-data.ts";
import { defineLayout, defineSection, defineTemplate } from "@platform/theme/define.ts";

import { registerThemeManifest } from "@platform/theme/manifest-registry.ts";
import { loadSectionViews } from "@platform/theme/section-loader-dev.ts";

const layouts = { "/theme/layout/setting.ts": { default: defineLayout({ label: "Layout", settings: [], slots: [] }) } };

test("theme catalog reports an invalid default section export with its source file", () => {
  const sections = { "/theme/sections/incomplete/setting.ts": { default: {} } };

  assert.throws(
    () => createThemeCatalog(layouts, {}, sections),
    /\/theme\/sections\/incomplete\/setting\.ts: Expected a default export from defineSection\(\)\./,
  );
});

test("theme catalog orders valid sections and preserves their compatibility functions", () => {
  const definition = defineSection({ label: "Section", groups: ["page"], settings: [] });
  const { themeCatalog, compatibleCatalogContent } = createThemeCatalog(layouts, {}, {
    "/theme/sections/zeta/setting.ts": { default: definition },
    "/theme/sections/alpha/setting.ts": {
      default: definition,
      compatible: content => ({ ...content, migrated: true }),
    },
  });

  assert.deepEqual(themeCatalog.sections.map(section => section.key), ["alpha", "zeta"]);
  assert.deepEqual(compatibleCatalogContent("section", "alpha", { settings: {} }), { settings: {}, migrated: true });
});

test("theme catalog reports an invalid default template export with its source file", () => {
  assert.throws(
    () => createThemeCatalog(layouts, { "/theme/templates/incomplete/setting.ts": { default: {} } }, {}),
    /\/theme\/templates\/incomplete\/setting\.ts: Expected a default export from defineTemplate\(\)\./,
  );
});


test("a declared template instance uses its directory's compatibility function", () => {
  registerThemeManifest({
    package: { name: "Theme test" },
    site: {},
    templates: [{ key: "page", instanceKey: "showcase", label: "Showcase" }],
  });
  const { compatibleCatalogContent } = createThemeCatalog(layouts, {
    "/theme/templates/page/setting.ts": {
      default: defineTemplate({ label: "Page", settings: [], slots: [] }),
      compatible: content => ({ ...content, migrated: true }),
    },
  }, {});

  assert.deepEqual(compatibleCatalogContent("template", "showcase", { settings: {} }), { settings: {}, migrated: true });
});

test("the development loader skips keys without a section render file", async () => {
  const views = await loadSectionViews(["setting", "Not A Key", "../banner"]);
  assert.equal(views.size, 0);
});
