import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { demoArtifactMarker } from "../../../scripts/production-demo-boundary.mjs";

test("container publish checks the extracted paths before compose preflight", t => {
  const fixture = mkdtempSync(join(tmpdir(), "container-demo-publish-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const source = join(fixture, "source");
  const site = join(fixture, "site");
  const privateDir = join(fixture, "private");
  const bin = join(fixture, "bin");
  const publish = join(site, "deploy/container/scripts/publish.sh");
  for (const dir of [source, dirname(publish), privateDir, bin]) mkdirSync(dir, { recursive: true });
  const script = readFileSync(new URL("../../../deploy/container/scripts/publish.sh", import.meta.url), "utf8");
  assert.match(script, /^private=\/www\/server\/sitenera$/m);
  writeFileSync(publish, script.replace("private=/www/server/sitenera", "private=${TEST_PUBLISH_PRIVATE:?}"));
  copyFileSync(new URL("../../../deploy/container/scripts/check-demo-static.sh", import.meta.url), join(dirname(publish), "check-demo-static.sh"));
  writeFileSync(join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(bin, "docker"), "#!/bin/sh\necho 'Reached compose preflight' >&2\nexit 39\n", { mode: 0o700 });
  writeFileSync(join(source, "package-lock.json"), "{}");
  const legacy = ["packages/platform/theme/mock.ts", "packages/platform/theme/mock-data.ts"];
  for (const item of ["packages/platform/demo/example.ts", "packages/theme-lite/mocks/example.ts", "deploy/demo/index.html", ...legacy]) {
    const file = join(source, item);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "fixture");
  }
  symlinkSync("missing", join(source, "deploy/.demo-publish"));

  const publishArchive = (...entries: string[]) => {
    execFileSync("tar", ["-czf", join(site, "sitenera-source.tar.gz"), "-C", source, "package-lock.json", ...entries]);
    return spawnSync("bash", [publish], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ROLL_PROJECT: "fixture-store", TEST_PUBLISH_PRIVATE: privateDir },
    });
  };
  const rejected = publishArchive("././packages/platform/demo/example.ts", "packages/theme-lite/./mocks/example.ts", "deploy//demo/index.html", "deploy/.demo-publish", ...legacy);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /production source archive: packages\/platform\/demo/);
  assert.match(rejected.stderr, /production source archive: packages\/theme-lite\/mocks/);
  assert.match(rejected.stderr, /production source archive: deploy\/demo/);
  assert.match(rejected.stderr, /production source archive: deploy\/\.demo-publish/);
  for (const file of legacy) assert.ok(rejected.stderr.includes(`production source archive: ${file}`), rejected.stderr);
  assert.doesNotMatch(rejected.stderr, /Reached compose preflight/);

  for (const page of ["apps/sitenera/public/customer-preview/index.html", "apps/admin/src/public/customer-preview"]) {
    mkdirSync(dirname(join(source, page)), { recursive: true });
    writeFileSync(join(source, page), `<!doctype html><p>Example</p>\n${demoArtifactMarker}\n`);
    const copied = publishArchive(page);
    assert.equal(copied.status, 1, copied.stderr);
    assert.match(copied.stderr, /Demo artifact in production static files/);
    assert.doesNotMatch(copied.stderr, /Reached compose preflight/);
  }

  const link = "apps/sitenera/public/legacy-preview";
  symlinkSync("../../../deploy/demo", join(source, link));
  const linked = publishArchive(link);
  assert.equal(linked.status, 1, linked.stderr);
  assert.match(linked.stderr, /Demo artifact in production static files: .*legacy-preview/);
  assert.doesNotMatch(linked.stderr, /Reached compose preflight/);

  const clean = publishArchive();
  assert.equal(clean.status, 39, clean.stderr);
  assert.match(clean.stderr, /Reached compose preflight/);
});
