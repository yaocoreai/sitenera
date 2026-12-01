import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("prebuilt Admin must match the checked source before publish preflight", t => {
  const dir = mkdtempSync(join(tmpdir(), "prebuilt-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const site = join(dir, "site"), source = join(dir, "source"), artifact = join(dir, "artifact");
  const privateDir = join(dir, "private"), bin = join(dir, "bin"), scripts = join(site, "deploy/container/scripts");
  for (const path of [scripts, source, artifact, privateDir, bin]) mkdirSync(path, { recursive: true });
  const publish = join(scripts, "publish.sh");
  const publishSource = readFileSync(new URL("../../../deploy/container/scripts/publish.sh", import.meta.url), "utf8");
  writeFileSync(publish, publishSource.replace("private=/www/server/sitenera", "private=${TEST_PUBLISH_PRIVATE:?}"));
  copyFileSync(new URL("../../../deploy/container/scripts/check-demo-static.sh", import.meta.url), join(scripts, "check-demo-static.sh"));
  const write = (root: string, path: string, contents: string) => {
    const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, contents);
  };
  write(source, "package-lock.json", "{}");
  mkdirSync(join(source, "scripts"));
  copyFileSync(new URL("../../../scripts/production-demo-boundary.mjs", import.meta.url), join(source, "scripts/production-demo-boundary.mjs"));
  const originHelper = "apps/admin/src/api/http/first-service-origin.ts";
  mkdirSync(dirname(join(source, originHelper)), { recursive: true });
  copyFileSync(new URL(`../../../${originHelper}`, import.meta.url), join(source, originHelper));
  const sourceArchive = join(site, "sitenera-source.tar.gz");
  execFileSync("tar", ["-czf", sourceArchive, "-C", source, "."]);
  const sourceHash = digest(sourceArchive);
  for (const path of ["agent/package.json", "agent/route.ts", "agent/node.ts", "agent/container.mjs", "agent/container.json", "start-container.sh", "default.conf.template", "html/index.html"]) write(artifact, path, "fixture");
  write(artifact, "agent/container.json", JSON.stringify({ serviceOrigin: "https://store.example.com" }));
  writeFileSync(join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(bin, "docker"), "#!/bin/sh\necho reached-compose >&2\nexit 39\n", { mode: 0o700 });
  const adminArchive = join(site, "sitenera-admin-prebuilt.tar.gz");
  const pack = (hash: string) => {
    write(artifact, "source.sha256", `${hash}\n`);
    execFileSync("tar", ["-czf", adminArchive, "-C", artifact, "."]);
  };
  const run = (adminHash: string, sourceValue = sourceHash) => spawnSync("bash", [publish], {
    encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SERVICE_ORIGINS: "https://store.example.com", SITE_HOSTS: "store.example.com", ROLL_SITE_HOST: "store.example.com", ROLL_PROJECT: "fixture-store", RELEASE_PROBE_PATH: "/products/example", TEST_PUBLISH_PRIVATE: privateDir, SOURCE_ARCHIVE_SHA256: sourceValue, ADMIN_ARCHIVE_SHA256: adminHash },
  });
  pack("0".repeat(64));
  let result = run(digest(adminArchive));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Admin archive does not match source archive/);
  assert.doesNotMatch(result.stderr, /reached-compose/);
  pack(sourceHash);
  result = run("0".repeat(64));
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /reached-compose/);
  result = run(digest(adminArchive), "0".repeat(64));
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /reached-compose/);
  write(artifact, "agent/container.json", JSON.stringify({ serviceOrigin: "https://other.example.com" }));
  pack(sourceHash);
  result = run(digest(adminArchive));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Admin archive Service origin does not match the release/);
  assert.doesNotMatch(result.stderr, /reached-compose/);
  write(artifact, "agent/container.json", JSON.stringify({ serviceOrigin: "https://store.example.com" }));
  write(artifact, "html/index.html", "<!-- sitenera:theme-demo -->");
  pack(sourceHash);
  result = run(digest(adminArchive));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Demo artifact cannot enter/);
  assert.doesNotMatch(result.stderr, /reached-compose/);
  write(artifact, "html/index.html", "production");
  pack(sourceHash);
  result = run(digest(adminArchive));
  assert.equal(result.status, 39, result.stderr);
  assert.match(result.stderr, /reached-compose/);
});

test("browser release records probe and publish outcomes", t => {
  const dir = mkdtempSync(join(tmpdir(), "browser-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "site"), privateDir = join(dir, "private"), source = join(dir, "source"), bin = join(dir, "bin");
  for (const path of [root, join(privateDir, "backup"), join(source, "deploy/container/scripts"), bin]) mkdirSync(path, { recursive: true });
  writeFileSync(join(source, "deploy/container/scripts/publish.sh"), 'echo "publish fixture"; exit "${TEST_PUBLISH_STATUS:-0}"\n');
  writeFileSync(join(source, "deploy/container/scripts/check-demo-static.sh"), "exit 0\n");
  const archive = join(root, "sitenera-source.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", source, "./deploy/container/scripts/publish.sh", "./deploy/container/scripts/check-demo-static.sh"]);
  const release = join(dir, "release.sh");
  const original = readFileSync(new URL("../../../deploy/container/scripts/browser-release.sh", import.meta.url), "utf8");
  writeFileSync(release, original.replace("root=/www/wwwroot/sitenera", `root=${root}`).replace("private=/www/server/sitenera", `private=${privateDir}`));
  writeFileSync(join(bin, "docker"), `#!/bin/sh\ncase "$1" in info) echo /;; inspect) echo stable;; ps) echo healthy;; esac\n`, { mode: 0o700 });
  writeFileSync(join(bin, "curl"), '#!/bin/sh\nprintf "probe 200\\n"\n', { mode: 0o700 });
  for (const expected of [0, 7]) {
    const result = spawnSync("bash", [release, digest(archive)], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SERVICE_ORIGINS: "https://store.example.com", SITE_HOSTS: "store.example.com", ROLL_SITE_HOST: "store.example.com", ROLL_PROJECT: "fixture-store", RELEASE_PROBE_PATH: "/products/example", TEST_PUBLISH_STATUS: String(expected) }, timeout: 15000 });
    assert.equal(result.status, expected, result.stderr);
    const audit = result.stdout.match(/Release audit: (.+)/)?.[1];
    assert.ok(audit, result.stdout);
    assert.equal(readFileSync(join(audit, "status"), "utf8").trim(), String(expected));
    assert.match(readFileSync(join(audit, "deploy.log"), "utf8"), /publish fixture/);
    for (const label of ["public", "origin", "detail"]) assert.ok(readFileSync(join(audit, `${label}.probe`), "utf8").length > 0);
  }
});

test("packaged update builds the matching Admin mode and calls rolling release", t => {
  const dir = mkdtempSync(join(tmpdir(), "container-update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, "source.tar.gz"), source = join(dir, "source"), site = join(dir, "site"), privateDir = join(dir, "private"), bin = join(dir, "bin"), admin = join(dir, "admin");
  for (const path of [source, join(site, "deploy/container/scripts"), privateDir, bin, admin]) mkdirSync(path, { recursive: true });
  execFileSync("bash", [new URL("../../../deploy/container/scripts/release.sh", import.meta.url).pathname, "pack", archive], { stdio: "pipe" });
  execFileSync("tar", ["-xzf", archive, "-C", source]);
  const update = join(source, "deploy/container/scripts/update.sh");
  writeFileSync(update, readFileSync(update, "utf8").replace("private=/www/server/sitenera", `private=${privateDir}`));
  const dockerLog = join(dir, "docker.log"), rollLog = join(dir, "roll.log");
  writeFileSync(join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(bin, "docker"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_DOCKER_LOG"\n[ "$1" != info ] || echo /\nif [ "$1" = build ] && [ -n "${TEST_BUILD_FAILURE:-}" ]; then case "$*" in *"$TEST_BUILD_FAILURE"*) exit 23;; esac; fi\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(bin, "df"), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/test 99999999 1 99999998 1%% /\\n"\n', { mode: 0o700 });
  if (process.platform === "darwin") writeFileSync(join(bin, "sed"), '#!/bin/sh\n[ "$1" = -i ] && shift && exec /usr/bin/sed -i "" "$@"\nexec /usr/bin/sed "$@"\n', { mode: 0o700 });
  writeFileSync(join(site, "deploy/container/scripts/roll.sh"), '#!/bin/sh\nprintf "%s\\n" "$*" > "$TEST_ROLL_LOG"\n', { mode: 0o700 });
  for (const prebuilt of [false, true]) {
    writeFileSync(dockerLog, "");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SERVICE_ORIGINS: "https://store.example.com", SITE_HOSTS: "store.example.com", ROLL_SITE_HOST: "store.example.com", ROLL_PROJECT: "fixture-store", RELEASE_PROBE_PATH: "/products/example", SITE_ROOT: site, TEST_DOCKER_LOG: dockerLog, TEST_ROLL_LOG: rollLog, ADMIN_PREBUILT_DIR: prebuilt ? admin : "" };
    const result = spawnSync("bash", [update], { encoding: "utf8", env, timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(dockerLog, "utf8");
    assert.match(calls, /dockerfile|Dockerfile/);
    assert.match(calls, prebuilt ? /admin\/prebuilt\.Dockerfile/ : /admin\/build\.Dockerfile/);
    if (prebuilt) assert.ok(calls.includes(admin));
    assert.match(readFileSync(rollLog, "utf8"), /^release sitenera-web:\S+ sitenera-admin:\S+/);
  }
  for (const failure of ["sitenera/Dockerfile", "admin/prebuilt.Dockerfile"]) {
    rmSync(rollLog, { force: true });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SERVICE_ORIGINS: "https://store.example.com", SITE_HOSTS: "store.example.com", ROLL_SITE_HOST: "store.example.com", ROLL_PROJECT: "fixture-store", RELEASE_PROBE_PATH: "/products/example", SITE_ROOT: site, TEST_DOCKER_LOG: dockerLog, TEST_ROLL_LOG: rollLog, ADMIN_PREBUILT_DIR: admin, TEST_BUILD_FAILURE: failure };
    const result = spawnSync("bash", [update], { encoding: "utf8", env, timeout: 30000 });
    assert.equal(result.status, 23, `${failure}: ${result.stderr}`);
    assert.throws(() => readFileSync(rollLog), { code: "ENOENT" });
  }
});
