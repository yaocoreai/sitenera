import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "vite";

import { applyEdits, extract } from "../scripts/i18n/extract.ts";
import { sceneChecksum, textHash } from "../scripts/i18n/hash.ts";
import { sceneContext, sceneKey } from "../scripts/i18n/scene.ts";
import { scanDirectory } from "../scripts/i18n/scan.ts";
import { i18nPlugin, manifestModuleId } from "../scripts/i18n/vite.ts";

test("text hashes are stable and short", () => {
  assert.equal(textHash("Save"), textHash("Save"));
  assert.notEqual(textHash("Save"), textHash("Save "));
  assert.match(textHash("Save"), /^[0-9a-f]{12}$/);
});

test("scene keys follow the file path", () => {
  assert.equal(sceneKey("features/cms/assets/pages/asset-management-page.tsx"), "admin-ui.features.cms.assets.pages.asset-management-page");
  assert.equal(sceneKey("common/ui/Date_Picker.tsx"), "admin-ui.common.ui.date-picker");
});

test("scene context uses the longest matching description", () => {
  const descriptions = [["features/", "features"], ["features/cms/", "content"]] as const;
  assert.equal(sceneContext("features/cms/x.ts", descriptions), "Sitenera admin console interface text: content");
  assert.equal(sceneContext("other/x.ts", descriptions), "Sitenera admin console interface text");
});

test("t, msg and <T> literals are collected", () => {
  const code = `
    const a = t("Save");
    const b = msg("Cancel");
    const c = t("Hello {name}", { name });
    const d = <T>Welcome back</T>;
  `;
  const found = extract("a.tsx", code);
  assert.deepEqual(found.entries.map((entry) => entry.text), ["Save", "Cancel", "Hello {name}", "Welcome back"]);
  assert.deepEqual(found.problems, []);
  assert.deepEqual(found.edits, []);
});

test("collects the CMS module navigation group and breadcrumb labels", () => {
  const file = new URL("../src/features/cms/modules/navigation/module-entry-navigation-provider.ts", import.meta.url);
  const found = extract(file.pathname, readFileSync(file, "utf8"));
  assert.deepEqual(found.entries.map(({ text }) => text).sort(), ["Models", "Pages", "{name} entries"]);
});

test("collects conditional and fallback choices without collecting the condition", () => {
  const code = 't(count === 1 ? "{count} entry" : "{count} entries", { count }); t(label ?? "Untitled");';
  const found = extract("dashboard.tsx", code, "admin-ui.dashboard");
  assert.deepEqual(found.entries.map(({ text }) => text), ["{count} entry", "{count} entries", "Untitled"]);
  assert.deepEqual(found.problems, []);
  assert.equal(applyEdits(code, found.edits),
    't(count === 1 ? "{count} entry" : "{count} entries", { count }, "admin-ui.dashboard"); t(label ?? "Untitled", undefined, "admin-ui.dashboard");');
});

test("<T> variables become named placeholders and are rewritten", () => {
  const code = `const view = <p><T>Hello {user.name}, you have {count} new items</T></p>;`;
  const found = extract("a.tsx", code, "admin-ui.page");
  assert.deepEqual(found.entries.map((entry) => entry.text), ["Hello {name}, you have {count} new items"]);
  assert.equal(
    applyEdits(code, found.edits),
    `const view = <p><AdminI18nMessage source={"Hello {name}, you have {count} new items"} scene={"admin-ui.page"} values={{ name: user.name, count }} /></p>;`,
  );
});

test("<T> collapses JSX whitespace like React does", () => {
  const found = extract("a.tsx", `const view = <T>\n    Line one\n    line two\n  </T>;`);
  assert.deepEqual(found.entries.map((entry) => entry.text), ["Line one line two"]);
});

test("generic placeholders, built strings and unsupported children are reported", () => {
  const code = `
    t("Total {value}", { value: 1 });
    t(\`Hi \${name}\`);
    t("Name " + label);
    const a = <T>Hello {a.b()}</T>;
    const b = <T>Hello <b>there</b></T>;
    t("Missing {name}", {});
  `;
  const messages = extract("a.tsx", code).problems.map((problem) => problem.message);
  assert.equal(messages.length, 6);
  assert.ok(messages.some((message) => message.includes("{value}")));
  assert.ok(messages.some((message) => message.includes("not a built string")));
  assert.ok(messages.some((message) => message.includes("descriptive name")));
  assert.ok(messages.some((message) => message.includes("only supports text and variables")));
  assert.ok(messages.some((message) => message.includes("{name} is not provided")));
});

test("scanDirectory groups texts by file and honors skip", () => {
  const root = mkdtempSync(join(tmpdir(), "i18n-scan-"));
  try {
    mkdirSync(join(root, "features/a"), { recursive: true });
    mkdirSync(join(root, "features/demos"), { recursive: true });
    mkdirSync(join(root, "common/i18n"), { recursive: true });
    writeFileSync(join(root, "features/a/page.tsx"), `export const a = t("Save"); export const b = t("Save");`);
    writeFileSync(join(root, "features/a/plain.ts"), `export const x = 1;`);
    writeFileSync(join(root, "features/demos/page.tsx"), `export const a = t("Skipped");`);
    writeFileSync(join(root, "common/i18n/text.ts"), `export const a = t("Runtime");`);
    const result = scanDirectory({ root, descriptions: [], skip: (path) => path.includes("/demos/") });
    assert.deepEqual(Object.keys(result.manifest.scenes), ["admin-ui.features.a.page"]);
    assert.deepEqual(result.manifest.scenes["admin-ui.features.a.page"]?.texts, { [textHash("Save")]: "Save" });
    assert.deepEqual(result.problems, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Vite transforms direct calls and reactive JSX with the same scene", () => {
  const code = 'const first = t("Open"); const view = <T>Hello {name}</T>;';
  const { edits } = extract("page.tsx", code, "admin-ui.page");
  assert.equal(applyEdits(code, edits),
    'const first = t("Open", undefined, "admin-ui.page"); const view = <AdminI18nMessage source={"Hello {name}"} scene={"admin-ui.page"} values={{ name }} />;');
});

test("Vite refreshes the loaded manifest when an unopened source is edited, added, or removed", { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "admin-i18n-hot-"));
  const source = join(root, "copy.ts");
  const added = join(root, "more.ts");
  writeFileSync(source, 'const label = msg("Original label");');
  let updated: (() => void) | undefined;
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    server: {
      middlewareMode: true,
      ws: false,
      watch: null,
      async hotUpdateEnvironments(vite, update) {
        await Promise.all(Object.values(vite.environments).map(update));
        updated?.();
      },
    },
    plugins: [i18nPlugin({ root, descriptions: [], runtime: "unused" })],
  });
  const code = async () => (await server.environments.client.transformRequest(manifestModuleId))?.code;
  const notify = (kind: "change" | "add" | "unlink", path: string) => new Promise<void>((resolve) => {
    updated = resolve;
    server.watcher.emit(kind, path);
  });
  try {
    assert.match((await code()) ?? "", /Original label/);
    writeFileSync(source, 'const label = msg("Updated label");');
    await notify("change", source);
    assert.match((await code()) ?? "", /Updated label/);
    assert.ok((await code())?.includes(sceneChecksum({ [textHash("Updated label")]: "Updated label" })));
    writeFileSync(added, 'const label = msg("Added label");');
    await notify("add", added);
    assert.match((await code()) ?? "", /Added label/);
    rmSync(source);
    await notify("unlink", source);
    assert.doesNotMatch((await code()) ?? "", /Updated label/);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
