import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const projectRoot = resolve(import.meta.dirname, "../../..");
const adminEnums = resolve(projectRoot, "apps/admin/src/enums");
const catalogFiles = [
  "countries.ts",
  "regions.ts",
  "languages.ts",
  "currencies.ts",
  "timezones.ts",
] as const;

describe("admin reference catalogs", () => {
  it("keeps reference catalogs in admin enums, not database seeds", async () => {
    const seeds = await readdir(resolve(projectRoot, "database/seeds"));
    assert.deepEqual(seeds.filter(name => !name.startsWith(".") && !/^example_[a-z0-9_]+\.ts$/.test(name)), []);
    for (const file of catalogFiles) {
      const source = await readFile(resolve(adminEnums, file), "utf8");
      assert.ok(source.length > 0, file);
      assert.doesNotMatch(source, /^import /m, file);
      assert.doesNotMatch(source, /export function /, file);
    }
    const navigation = await readFile(resolve(projectRoot, "apps/admin/src/config/navigation.ts"), "utf8");
    assert.match(navigation, /export const adminNavigationTemplate\b/);
    const shell = await readFile(resolve(projectRoot, "apps/admin/src/config/shell.ts"), "utf8");
    assert.match(shell, /from ["']@admin\/config\/navigation["']/);
    assert.equal((await readdir(adminEnums)).includes("navigation.ts"), false);
  });

  it("labels analytics countries and locales from admin enums before Intl", async () => {
    const format = await readFile(resolve(projectRoot, "apps/admin/src/features/analytics/lib/format.ts"), "utf8");
    const place = await readFile(resolve(projectRoot, "apps/admin/src/features/analytics/lib/place-labels.ts"), "utf8");
    assert.match(format, /export function countryLabel\b/);
    assert.match(format, /export function localeLabel\b/);
    assert.match(format, /kind === "country"\) return countryLabel\(key\)/);
    assert.match(format, /kind === "locale"\) return localeLabel\(key\)/);
    assert.doesNotMatch(format, /kind === "country"\) return intlRegionLabel\(key\)/);
    assert.doesNotMatch(format, /kind === "locale"\) return intlLanguageLabel\(key\)/);
    assert.match(format, /from ["']@admin\/common\/utils\/countries["']/);
    assert.match(format, /from ["']@admin\/common\/utils\/languages["']/);
    assert.match(place, /from ["']@admin\/common\/utils\/regions["']/);
    assert.match(place, /\bcountryLabel\b/);
    assert.match(place, /\blocaleLabel\b/);
  });

  it("seeds autocomplete empty-query suggestions via option-search helpers", async () => {
    const optionSearch = await readFile(
      resolve(projectRoot, "apps/admin/src/common/form/option-search.ts"),
      "utf8",
    );
    const install = await readFile(
      resolve(projectRoot, "apps/admin/src/features/install/components/install-form.tsx"),
      "utf8",
    );
    const site = await readFile(
      resolve(projectRoot, "apps/admin/src/features/cms/site/components/site-basic-form.tsx"),
      "utf8",
    );
    const specifier = /from ['"]@admin\/common\/form\/option-search['"]/;
    assert.equal((await readdir(adminEnums)).includes("option-search.ts"), false);
    assert.match(optionSearch, /export function mergeFormOptions\b/);
    assert.match(optionSearch, /export function searchFormOptions\b/);
    assert.match(optionSearch, /export function optionsForValues\b/);
    assert.match(install, /from ['"]@admin\/common\/utils\/languages['"]/);
    assert.match(install, /from ['"]@admin\/common\/utils\/currencies['"]/);
    assert.match(install, /searchLanguageOptions\(""\)/);
    assert.match(install, /searchCurrencyOptions\(""\)/);
    assert.match(site, specifier);
    assert.match(site, /from ["']@admin\/common\/utils\/languages["']/);
    assert.match(site, /from ["']@admin\/common\/utils\/currencies["']/);
    const helperFiles = ["code-catalog.ts", "languages.ts", "timezones.ts", "regions.ts"] as const;
    for (const file of helperFiles) {
      const source = await readFile(resolve(projectRoot, "apps/admin/src/common/utils", file), "utf8");
      assert.match(source, specifier, file);
    }
    for (const file of catalogFiles) {
      const source = await readFile(resolve(adminEnums, file), "utf8");
      assert.doesNotMatch(source, specifier, file);
    }
  });
});
