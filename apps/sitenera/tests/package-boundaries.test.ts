import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { build, isFileServingAllowed, resolveConfig } from "vite";
import { build as bundle } from "esbuild";
import { blockDemoArtifacts, blockDemoModules, blockEsbuildDemoModules, checkCloudflareDeployArgs, demoArtifactMarker, isDemoModule } from "../../../scripts/production-demo-boundary.mjs";
import { assertPrivateStorageDirectory, denyDevDirectory, devPrivateFiles } from "../../../scripts/dev-private-files.mjs";
import { sliderCaptchaEnglish } from "../../../scripts/slider-captcha-english.mjs";

const root = path.resolve(import.meta.dirname, "../../..");

test("the bundled slider CAPTCHA uses English vendor fallbacks", async () => {
  const result = await build({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [sliderCaptchaEnglish()],
    build: {
      write: false,
      lib: { entry: path.join(root, "node_modules/rc-slider-captcha/dist/index.esm.js"), formats: ["es"] },
      rolldownOptions: { external: ["react", "react-dom", "classnames"] },
    },
  });
  const bundles = Array.isArray(result) ? result : [result];
  const code = bundles.flatMap((bundle) => "output" in bundle
    ? bundle.output.flatMap((item) => item.type === "chunk" ? [item.code] : [])
    : []).join("\n");
  assert.match(code, /Slide to complete the puzzle/);
  assert.match(code, /Too many attempts\. Click to retry\./);
  assert.doesNotMatch(code, /\p{Script=Han}/u);
});

test("development file serving denies private workspace files", async (t) => {
  const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "sitenera-dev-files-")));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const storage = path.join(workspace, "local [test] files");
  const actualStorage = path.join(workspace, "private-media");
  mkdirSync(actualStorage);
  symlinkSync(actualStorage, storage);
  assert.throws(() => assertPrivateStorageDirectory(path.join(storage, "not-created"), actualStorage), /outside the public assets directory/);
  assert.doesNotThrow(() => assertPrivateStorageDirectory(storage, path.join(workspace, "other-public")));

  const config = await resolveConfig({
    configFile: false,
    root: workspace,
    server: { fs: { allow: [workspace], deny: [...devPrivateFiles, ...denyDevDirectory(storage)] } },
  }, "serve");
  for (const relative of [
    "local [test] files/objects/record",
    "private-media/objects/record",
    "wrangler.local.jsonc",
    ".dev.vars.cloudflare",
    "packages/theme-lite/.env.local",
    "packages/theme-lite/fixture.local.env",
    "apps/admin/.npmrc",
    "apps/admin/.yarnrc",
    "apps/admin/.yarnrc.yml",
    "apps/sitenera/fixture.key",
    "apps/sitenera/fixture.p12",
    ".wrangler/state/fixture.json",
    "packages/platform/runtime/d1-backups/fixture.json",
    "deploy/cloudflare/sitenera/server/wrangler.json",
  ]) {
    const file = path.join(workspace, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "Fixture");
    assert.equal(isFileServingAllowed(config, file), false, relative);
  }
  const asset = path.join(workspace, "public.txt");
  writeFileSync(asset, "Public fixture");
  assert.equal(isFileServingAllowed(config, asset), true);
});
test("Admin development cannot serve a workspace filesystem storage directory", async () => {
  const storage = path.join(root, "filesystem storage [fixture]");
  const previous = process.env.STORAGE_DIR;
  process.env.STORAGE_DIR = storage;
  try {
    const config = await resolveConfig({
      configFile: path.join(root, "apps/admin/vite.config.ts"),
      mode: "standalone",
      logLevel: "silent",
    }, "serve");
    assert.equal(isFileServingAllowed(config, path.join(storage, "objects", "record")), false);
    assert.equal(isFileServingAllowed(config, path.join(root, "apps/admin/src/index.html")), true);
  } finally {
    if (previous === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = previous;
  }
});

const specifier = /(?:\bfrom\s*|import\s*\(\s*|import\s+)(['"])(@[^'"]+)\1/g;
const relativeSpecifier = /(?:\bfrom\s*|import\s*\(\s*|import\s+)(['"])(\.[^'"]+)\1/g;
const homes = ["packages/platform/demo", "packages/platform", "packages/service", "packages/theme-lite", "apps/admin", "apps/sitenera"];
const downward: Record<string, ReadonlySet<string>> = {
  "packages/platform/demo": new Set(["packages/platform/demo", "packages/platform"]),
  "packages/platform": new Set(["packages/platform"]),
  "packages/service": new Set(["packages/service", "packages/platform"]),
  "packages/theme-lite": new Set(["packages/theme-lite", "packages/platform", "packages/platform/demo"]),
  "apps/admin": new Set(["apps/admin"]),
  "apps/sitenera": new Set(["apps/sitenera", "packages/platform", "packages/service", "packages/theme-lite"]),
};

function files(dir: string): string[] {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "tests") continue;
    const full = path.join(dir, entry.name);
    if (repoPath(full) === "packages/platform/runtime/d1-backups") continue;
    if (entry.isDirectory()) found.push(...files(full));
    else if (/\.(?:ts|tsx|mjs|astro)$/.test(entry.name)) found.push(full);
  }
  return found;
}

function imports(file: string) {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(specifier)].map((match) => match[2]);
}

function repoPath(file: string) {
  return path.relative(root, file).split(path.sep).join("/");
}

function homeOf(file: string) {
  const relative = repoPath(file);
  return homes.find((home) => relative === home || relative.startsWith(`${home}/`));
}

test("workspace packages only import downward", () => {
  const violations = [];
  const rules = [
    { dir: "packages/platform", blocked: ["@service/", "@sitenera/", "@admin/"] },
    { dir: "packages/service", blocked: ["@platform/theme/", "@theme/", "@sitenera/", "@admin/"] },
    { dir: "packages/theme-lite", blocked: ["@service/", "@sitenera/", "@admin/"] },
    { dir: "apps/admin", blocked: ["@platform/", "@service/", "@theme/", "@sitenera/"] },
    { dir: "apps/sitenera", blocked: ["@admin/"] },
  ];
  for (const rule of rules) {
    for (const file of files(path.join(root, rule.dir))) {
      if (!statSync(file).isFile()) continue;
      const relative = repoPath(file);
      const demoSource = isDemoModule(relative);
      const blocked = rule.dir === "packages/platform" && !demoSource
        ? [...rule.blocked, relative.startsWith("packages/platform/theme/") ? "@theme/snippets/" : "@theme/"]
        : rule.blocked;
      for (const imported of imports(file)) {
        if (imported === "@sitenera/demo/mock" && /^packages\/[^/]+\/mocks\//.test(relative)) continue;
        if ((!demoSource && isDemoModule(imported)) || blocked.some((prefix) => imported === prefix || imported.startsWith(prefix))) {
          violations.push(`${relative} imports ${imported}`);
        }
      }
      const text = readFileSync(file, "utf8");
      if (blocked.includes("@theme/") && text.includes("@theme/")) {
        violations.push(`${relative} references @theme/`);
      }
      for (const match of text.matchAll(relativeSpecifier)) {
        const target = path.resolve(path.dirname(file), match[2]);
        const targetHome = homeOf(target);
        const sourceHome = homeOf(file);
        const demoDependency = !demoSource && isDemoModule(repoPath(target));
        const targetPath = repoPath(target);
        const serviceImportsTheme = sourceHome === "packages/service" && /^packages\/platform\/theme(?:\/|$)/.test(targetPath);
        const wrongDirection = targetHome && sourceHome && !downward[sourceHome]?.has(targetHome);
        if (demoDependency || serviceImportsTheme || wrongDirection) violations.push(`${relative} imports ${targetPath}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("production bundlers reject Demo imports, legacy paths and linked theme mocks", async t => {
  const workspace = mkdtempSync(path.join(tmpdir(), "production-demo-boundary-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const theme = path.join(workspace, "packages/platform/theme");
  const demo = path.join(workspace, "packages/platform/demo");
  const variantMocks = path.join(workspace, "packages/variant/mocks");
  mkdirSync(theme, { recursive: true });
  mkdirSync(demo, { recursive: true });
  mkdirSync(variantMocks, { recursive: true });
  const entry = path.join(theme, "entry.mjs");
  const fixture = 'throw new Error("Demo module loaded");';
  writeFileSync(path.join(demo, "example.mjs"), fixture);
  const linkedTarget = path.join(variantMocks, "example.ts");
  writeFileSync(linkedTarget, fixture);
  symlinkSync(linkedTarget, path.join(theme, "linked-mock.ts"));
  const legacy = ["catalog-dev.ts", "template-loader-dev.ts", "mock.ts", "mock-data.ts"];
  for (const file of legacy) writeFileSync(path.join(theme, file), fixture);
  const rejected = /Demo code cannot enter the production build/;
  for (const source of ["@sitenera/demo/mock", "../demo/example.mjs", "./linked-mock.ts", ...legacy.map(file => `./${file}`)]) {
    writeFileSync(entry, `import ${JSON.stringify(source)};`);
    await assert.rejects(build({
      root: workspace,
      configFile: false,
      logLevel: "silent",
      plugins: [blockDemoModules()],
      build: { write: false, rolldownOptions: { input: entry } },
    }), rejected);
    await assert.rejects(bundle({
      absWorkingDir: workspace,
      entryPoints: [entry],
      bundle: true,
      write: false,
      logLevel: "silent",
      plugins: [blockEsbuildDemoModules()],
    }), rejected);
  }
});

test("production static copying rejects marked HTML and links to Demo output", async t => {
  const workspace = mkdtempSync(path.join(tmpdir(), "production-demo-static-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const publicDir = path.join(workspace, "public");
  const demo = path.join(workspace, "deploy/demo");
  const entry = path.join(workspace, "entry.mjs");
  const page = path.join(publicDir, "customer-preview.html");
  mkdirSync(publicDir);
  mkdirSync(demo, { recursive: true });
  writeFileSync(entry, "globalThis.example = true;");
  writeFileSync(page, `<!doctype html><p>Example</p>\n${demoArtifactMarker}\n`);
  const buildStatic = () => build({
    root: workspace,
    configFile: false,
    logLevel: "silent",
    plugins: [blockDemoArtifacts()],
    build: { rolldownOptions: { input: entry } },
  });
  await assert.rejects(buildStatic(), /Demo artifact cannot enter the production build: .*customer-preview\.html/);
  const extensionless = path.join(publicDir, "customer-preview");
  writeFileSync(extensionless, `${" ".repeat(64 * 1024 - 5)}${demoArtifactMarker}\n`);
  writeFileSync(page, "<!doctype html><p>Ordinary static page</p>");
  await assert.rejects(buildStatic(), /Demo artifact cannot enter the production build: .*customer-preview$/m);
  rmSync(extensionless);
  const link = path.join(publicDir, "customer-assets");
  symlinkSync(demo, link);
  await assert.rejects(buildStatic(), /Demo artifact cannot enter the production build: .*customer-assets/);
  rmSync(link);
  const namedDemo = path.join(workspace, "deploy/theme-mocks/theme-lite");
  mkdirSync(namedDemo, { recursive: true });
  symlinkSync(namedDemo, link);
  await assert.rejects(buildStatic(), /Demo artifact cannot enter the production build: .*customer-assets/);
  rmSync(link);
  await buildStatic();
  assert.equal(readFileSync(path.join(workspace, "dist/customer-preview.html"), "utf8"), readFileSync(page, "utf8"));
});

test("production Cloudflare deployment options cannot replace verified inputs", () => {
  assert.doesNotThrow(() => checkCloudflareDeployArgs(["--dry-run", "--outdir", "result", "--message=release"]));
  for (const args of [
    ["--assets", "deploy/demo"], ["--assets=deploy/demo"], ["-c", "demo.json"], ["--config=demo.json"],
    ["--cwd", "deploy/demo"], ["deploy/demo"], ["--alias", "entry:deploy/demo"],
    ["--name", "other-worker"], ["--var=SERVICE_ORIGINS:https://other.example"],
  ]) assert.throws(() => checkCloudflareDeployArgs(args), /Unknown option|Unexpected argument/);
});
