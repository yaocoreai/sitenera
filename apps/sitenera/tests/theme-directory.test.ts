import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { inactiveThemeScanGlobs, mapThemeSpecifier, readThemeDirectoryName, resolveThemeDirectory } from "@platform/environment/theme-directory.mjs";

const packagesRoot = join(import.meta.dirname, "../../../packages");

describe("theme directory", () => {
  it("defaults a blank name to theme-lite and rejects a path", () => {
    assert.equal(readThemeDirectoryName(undefined), "theme-lite");
    assert.equal(readThemeDirectoryName(null), "theme-lite");
    assert.equal(readThemeDirectoryName(""), "theme-lite");
    assert.equal(readThemeDirectoryName("   "), "theme-lite");
    assert.equal(readThemeDirectoryName("  theme-migrate  "), "theme-migrate");
    assert.throws(() => readThemeDirectoryName(1), /THEME_DIR must be a string/);
    assert.throws(() => readThemeDirectoryName("theme/child"), /single directory name/);
    assert.throws(() => readThemeDirectoryName(".."), /single directory name/);
    assert.throws(() => readThemeDirectoryName(".theme"), /single directory name/);
  });

  it("resolves a theme directory that contains manifest.ts", async () => {
    const theme = resolveThemeDirectory(packagesRoot, undefined);
    assert.equal(theme.name, "theme-lite");
    assert.equal(theme.directory, join(packagesRoot, "theme-lite"));

    const root = await mkdtemp(join(tmpdir(), "sitenera-theme-dir-"));
    try {
      await mkdir(join(root, "blank"));
      assert.throws(() => resolveThemeDirectory(root, "blank"), new RegExp(`missing manifest\\.ts: ${escapeRegExp(join(root, "blank"))}`));
      assert.throws(() => resolveThemeDirectory(root, "missing"), new RegExp(`directory is missing: ${escapeRegExp(join(root, "missing"))}`));
      await writeFile(join(root, "blank", "manifest.ts"), "export default {};\n");
      assert.equal(resolveThemeDirectory(root, "blank").directory, join(root, "blank"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps unselected theme directories out of the dependency scan", async () => {
    const root = await mkdtemp(join(tmpdir(), "sitenera-theme-scan-"));
    try {
      await mkdir(join(root, "theme"));
      await mkdir(join(root, "theme-migrate"));
      await mkdir(join(root, "notes"));
      await writeFile(join(root, "theme", "manifest.ts"), "export default {};\n");
      await writeFile(join(root, "theme-migrate", "manifest.ts"), "export default {};\n");
      const selected = inactiveThemeScanGlobs(root, "theme-migrate").map((glob) => glob.replaceAll("\\", "/"));
      assert.deepEqual(selected, [`!${join(root, "theme").replaceAll("\\", "/")}/**`]);
      assert.equal(inactiveThemeScanGlobs(packagesRoot, "theme-migrate").some((glob) => glob.endsWith("/theme-migrate/**")), false);
      assert.equal(inactiveThemeScanGlobs(packagesRoot, "theme-migrate").some((glob) => glob.endsWith("/theme-lite/**")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("maps theme package aliases onto the selected directory", () => {
    assert.equal(mapThemeSpecifier("@theme/manifest.ts", "theme-migrate"), "theme-migrate/manifest.ts");
    assert.equal(mapThemeSpecifier("@theme/layout/setting.ts", "theme"), "theme/layout/setting.ts");
    assert.equal(mapThemeSpecifier("@theme/manifest", "theme-migrate"), "theme-migrate/manifest.ts");
    assert.equal(mapThemeSpecifier("@admin/other/layout/style.ts", "theme"), undefined);
    assert.equal(mapThemeSpecifier("@sitenera/demo/mock", "theme-migrate"), undefined);
  });

  it("resolves the theme package through the node alias from THEME_DIR", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", [
      "import { resolve } from './apps/sitenera/tests/alias-hooks.mjs';",
      "import { fileURLToPath } from 'node:url';",
      "const result = resolve('@theme/manifest.ts', {}, () => { throw new Error('next'); });",
      "process.stdout.write(fileURLToPath(result.url));",
    ].join("\n")], {
      cwd: join(import.meta.dirname, "../../.."),
      env: { ...process.env, THEME_DIR: "theme-lite" },
    });
    assert.equal(stdout, join(packagesRoot, "theme-lite/manifest.ts"));
  });
});

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
