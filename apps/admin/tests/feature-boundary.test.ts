import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";

const featuresRoot = "apps/admin/src/features";
const specRe = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;

function walk(directory: string, files: string[]) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) files.push(path);
  }
}

function isPublicEntry(context: string, subpath: string) {
  if (/(^|\/)public$/.test(subpath)) return true;
  if (context === "admin" && (subpath === "login" || subpath === "login/index")) return true;
  return context === "install" && (subpath === "index" || subpath === "");
}

function contexts() {
  return new Set(
    readdirSync(featuresRoot).filter((name) => statSync(join(featuresRoot, name)).isDirectory()),
  );
}

function privateImport(file: string, spec: string, knownContexts: Set<string>) {
  let rest = "";
  if (spec.startsWith("@admin/features/")) rest = spec.slice("@admin/features/".length);
  else if (spec.startsWith(".")) {
    const resolved = relative(featuresRoot, resolve(dirname(file), spec));
    if (resolved.startsWith("..") || resolved === "") return undefined;
    rest = resolved.split(sep).join("/");
  } else return undefined;
  rest = rest.replace(/\.(tsx?)$/, "");
  const sourceContext = relative(featuresRoot, file).split(sep)[0] ?? "";
  const [targetContext = "", ...tail] = rest.split("/");
  if (!knownContexts.has(targetContext) || targetContext === sourceContext) return undefined;
  if (isPublicEntry(targetContext, tail.join("/"))) return undefined;
  return `${file} -> ${rest}`;
}

test("private cross-context imports are recognized", () => {
  const knownContexts = contexts();
  const survey = "apps/admin/src/features/survey/field-types.ts";
  const cms = "apps/admin/src/features/cms/assets/lib/storage-folder.ts";
  assert.equal(privateImport(survey, "@admin/features/cms/contract/field-query.ts", knownContexts), `${survey} -> cms/contract/field-query`);
  assert.equal(privateImport(survey, "../cms/contract/field-query.ts", knownContexts), `${survey} -> cms/contract/field-query`);
  assert.equal(privateImport(survey, "@admin/features/cms/public", knownContexts), undefined);
  assert.equal(privateImport(survey, "@admin/features/cms/public.ts", knownContexts), undefined);
  assert.equal(privateImport(cms, "@admin/features/internal/storage/public", knownContexts), undefined);
  assert.equal(privateImport(cms, "@admin/features/admin/login", knownContexts), undefined);
  assert.equal(
    privateImport(cms, "@admin/features/admin/login/hooks/use-auth", knownContexts),
    `${cms} -> admin/login/hooks/use-auth`,
  );
  assert.equal(privateImport("apps/admin/src/features/cms/field/lib/field-definition.ts", "../../contract/field-query.ts", knownContexts), undefined);
});

test("admin features do not import another context's private modules", () => {
  const knownContexts = contexts();
  const files: string[] = [];
  walk(featuresRoot, files);
  const violations: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const specs = new Set<string>();
    for (const match of text.matchAll(specRe)) {
      if (match[1]) specs.add(match[1]);
    }
    for (const spec of specs) {
      const violation = privateImport(file, spec, knownContexts);
      if (violation) violations.push(violation);
    }
  }
  assert.deepEqual(violations, []);
});
