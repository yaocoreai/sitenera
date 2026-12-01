import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const originalImages = `services:\n  web:\n    image: "old-web-1"\n  web-2:\n    image: "old-web-2"\n  web-3:\n    image: "old-web-3"\n  admin:\n    image: "old-admin"\n`;
const originalUpstream = "original upstream configuration\n";

test("rolling release restores previous images and upstreams after each cutover failure", t => {
  for (const failure of ["success", "up:web-2", "up:web", "up:admin", "route:1", "route:2", "route:3", "signal:web-2", "up-always:web-2", "nginx-rollback"]) {
    const dir = mkdtempSync(join(tmpdir(), "rolling-rollback-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin"), scripts = join(dir, "scripts"), privateDir = join(dir, "private"), state = join(dir, "state");
    for (const path of [bin, scripts, join(privateDir, "backup"), state]) mkdirSync(path, { recursive: true });
    const roll = readFileSync(new URL("../../../deploy/container/scripts/roll.sh", import.meta.url), "utf8");
    writeFileSync(join(scripts, "roll.sh"), roll);
    writeFileSync(join(scripts, "upstreams.sh"), `route() {\n  local n=0\n  [[ ! -f "$TEST_STATE/routes" ]] || n=$(cat "$TEST_STATE/routes")\n  n=$((n+1)); echo "$n" > "$TEST_STATE/routes"\n  echo "$*" > "$NGINX_INCLUDE"\n  if [[ "$TEST_FAILURE" == "route:$n" || ( "$TEST_FAILURE" == nginx-rollback && "$n" == 1 ) ]]; then return 1; fi\n}\n`);
    writeFileSync(join(privateDir, "application-images.yml"), originalImages);
    const upstream = join(dir, "upstreams.conf"); writeFileSync(upstream, originalUpstream);
    for (const [name, image] of [["web", "old-web-1"], ["web-2", "old-web-2"], ["web-3", "old-web-3"], ["admin", "old-admin"]]) writeFileSync(join(state, name), image);
    writeFileSync(join(bin, "docker"), `#!/bin/bash
set -eu
if [[ "$1" == image ]]; then exit 0; fi
if [[ "$1" == inspect ]]; then
  target="${'${@: -1}'}"
  if [[ "$target" == *mysql-1 || "$target" == *redis-1 || "$target" == *duckdb-1 ]]; then echo "$target stable"; exit 0; fi
  if [[ "$*" == *State.Running* ]]; then echo true; exit 0; fi
  if [[ "$*" != *Config.Image* ]]; then exit 0; fi
  case "$target" in *web-1) service=web;; *web-2) service=web-2;; *web-3) service=web-3;; *admin-1) service=admin;; *) exit 1;; esac
  cat "$TEST_STATE/$service"; exit 0
fi
if [[ "$1" == stop && "$2" == fixture-store-web-3 ]]; then
  test "$(cat "$NGINX_INCLUDE")" = '19482 19484'
  touch "$TEST_STATE/retired"
  exit 0
fi
if [[ "$1" == compose ]]; then
  if [[ "$*" == *' up '* ]]; then
    service="${'${@: -1}'}"
    case "$service" in
      web) grep -qx '19484' "$NGINX_INCLUDE";;
      web-2) grep -qx '19482' "$NGINX_INCLUDE";;
      admin) grep -qx '19482 19484' "$NGINX_INCLUDE" || grep -qx 'original upstream configuration' "$NGINX_INCLUDE";;
      *) exit 1;;
    esac
    image=$(awk -v s="$service" '$1 == s ":" {found=1; next} found && $1 == "image:" {gsub(/"/, "", $2); print $2; exit}' "$TEST_PRIVATE/application-images.yml")
    echo "$image" > "$TEST_STATE/$service"
    if [[ "$TEST_FAILURE" == "signal:$service" && ! -f "$TEST_STATE/failed" ]]; then touch "$TEST_STATE/failed"; kill -TERM "$PPID"; exit 0; fi
    if [[ "$TEST_FAILURE" == "up-always:$service" ]]; then exit 1; fi
    if [[ "$TEST_FAILURE" == "up:$service" && ! -f "$TEST_STATE/failed" ]]; then touch "$TEST_STATE/failed"; exit 1; fi
  fi
  exit 0
fi
exit 1
`, { mode: 0o700 });
    writeFileSync(join(bin, "curl"), '#!/bin/sh\ncase "$*" in *%\{http_code\}*) printf "200";; *) printf "Sitenera admin console";; esac\n', { mode: 0o700 });
    const nginx = join(bin, "nginx"); writeFileSync(nginx, '#!/bin/sh\n[ "$TEST_FAILURE" != nginx-rollback ]\n', { mode: 0o700 });
    const result = spawnSync("bash", [join(scripts, "roll.sh"), "release", "new-web", "new-admin"], {
      encoding: "utf8", timeout: 10000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ROLL_PRIVATE: privateDir, ROLL_SITE_HOST: "store.example.com", ROLL_PROJECT: "fixture-store", NGINX_BIN: nginx, NGINX_INCLUDE: upstream, SITE_ROOT: dir, TEST_PRIVATE: privateDir, TEST_STATE: state, TEST_FAILURE: failure },
    });
    if (failure === "success") {
      assert.equal(result.status, 0, result.stderr);
      for (const name of ["web", "web-2"]) assert.equal(readFileSync(join(state, name), "utf8").trim(), "new-web");
      assert.equal(readFileSync(join(state, "admin"), "utf8").trim(), "new-admin");
      assert.equal(readFileSync(upstream, "utf8").trim(), "19482 19484");
      assert.doesNotMatch(readFileSync(join(privateDir, "application-images.yml"), "utf8"), /web-3/);
      assert.equal(readFileSync(join(state, "web-3"), "utf8"), "old-web-3");
      assert.equal(readFileSync(join(state, "retired"), "utf8"), "");
      continue;
    }
    assert.notEqual(result.status, 0, failure);
    if (failure.startsWith("up-always:") || failure === "nginx-rollback") {
      assert.match(result.stderr, /Automatic rollback failed; inspect container images and Nginx upstreams/, result.stderr);
      assert.doesNotMatch(result.stderr, /Restored previous release/);
      continue;
    }
    assert.match(result.stderr, /Restored previous release/, `${failure}: ${result.stderr}`);
    assert.equal(readFileSync(join(privateDir, "application-images.yml"), "utf8"), originalImages, failure);
    assert.equal(readFileSync(upstream, "utf8"), originalUpstream, failure);
    for (const [name, image] of [["web", "old-web-1"], ["web-2", "old-web-2"], ["web-3", "old-web-3"], ["admin", "old-admin"]]) assert.equal(readFileSync(join(state, name), "utf8").trim(), image, `${failure}: ${name}`);
  }
});

test("Nginx cutover waits for worker replacement and reports drain failures", t => {
  for (const scenario of ["success", "stale-worker", "socket-error", "nginx-error"]) {
    const dir = mkdtempSync(join(tmpdir(), "nginx-drain-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin"), state = join(dir, "state"); mkdirSync(bin); mkdirSync(state);
    const include = join(dir, "upstreams.conf"), pid = join(dir, "nginx.pid");
    writeFileSync(include, originalUpstream); writeFileSync(pid, "10\n");
    writeFileSync(join(bin, "ps"), `#!/bin/sh
if [ -f "$TEST_STATE/reloaded" ] && [ "$TEST_SCENARIO" != stale-worker ]; then
  echo '22 10 nginx: worker process'
else
  echo '11 10 nginx: worker process'
fi
`, { mode: 0o700 });
    writeFileSync(join(bin, "ss"), `#!/bin/sh
[ "$TEST_SCENARIO" != socket-error ] || exit 1
printf 'State Recv-Q Send-Q Local Address:Port Peer Address:Port\\n'
`, { mode: 0o700 });
    const nginx = join(bin, "nginx");
    writeFileSync(nginx, `#!/bin/sh
if [ "$1" = -t ] && [ "$TEST_SCENARIO" = nginx-error ] && [ ! -f "$TEST_STATE/failed" ]; then touch "$TEST_STATE/failed"; exit 1; fi
[ "$1" != -s ] || touch "$TEST_STATE/reloaded"
exit 0
`, { mode: 0o700 });
    const upstreamScript = new URL("../../../deploy/container/scripts/upstreams.sh", import.meta.url).pathname;
    const result = spawnSync("bash", ["-c", '. "$1"; route 19482 19484', "bash", upstreamScript], {
      encoding: "utf8", timeout: 10000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, WEB_PORT: "19482", WEB2_PORT: "19484", WEB3_PORT: "19485", ADMIN_PORT: "19483", NGINX_BIN: nginx, NGINX_PIDFILE: pid, NGINX_INCLUDE: include, NGINX_DRAIN_TIMEOUT: "1", TEST_STATE: state, TEST_SCENARIO: scenario },
    });
    assert.equal(result.status, scenario === "success" ? 0 : 1, `${scenario}: ${result.stderr}`);
    if (scenario === "success") {
      const config = readFileSync(include, "utf8");
      assert.match(config, /zone sitenera_web 64k;/);
      for (const port of [19482, 19484]) assert.ok(config.includes(`server 127.0.0.1:${port} max_fails=1 fail_timeout=1s;`));
      assert.doesNotMatch(config, /19485/);
      assert.ok(config.includes("upstream sitenera_admin { server 127.0.0.1:19483; }"));
    }
    if (scenario === "stale-worker") assert.match(result.stderr, /Remaining old worker PIDs: 11/);
    if (scenario === "socket-error") assert.match(result.stderr, /Failed to inspect connections/);
    if (scenario === "nginx-error") assert.equal(readFileSync(include, "utf8"), originalUpstream);
  }
});
