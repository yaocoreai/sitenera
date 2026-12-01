import assert from "node:assert/strict";
import test from "node:test";

test("theme manifest survives a development module reload", async () => {
  const path = new URL("../../../packages/platform/theme/manifest-registry.ts", import.meta.url).href;
  const first: typeof import("@platform/theme/manifest-registry.ts") = await import(`${path}?first`);
  const reloaded: typeof import("@platform/theme/manifest-registry.ts") = await import(`${path}?reloaded`);
  const original = first.themeManifest();
  const manifest = {
    package: { name: "Reload test" },
    site: {},
    templates: [{ key: "page", instanceKey: "showcase", label: "Showcase" }],
  };
  try {
    first.registerThemeManifest(manifest);
    assert.equal(reloaded.themeManifest(), manifest);
    assert.equal(reloaded.themeTemplateDirectory("showcase", ["page"]), "page");
    reloaded.registerThemeManifest(original);
    assert.equal(first.themeManifest(), original);
  } finally {
    first.registerThemeManifest(original);
  }
});
