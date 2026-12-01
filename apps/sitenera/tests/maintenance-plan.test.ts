import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { cloudflareProxyOptions, maintenanceEnvironment, withCloudflareApiToken } from "../scripts/maintenance/environment.ts";
import { cloudflareDirectConfig } from "../scripts/maintenance/cloudflare.ts";
import {
  confirmEndpointAccepted,
  confirmMode,
  parseMaintenanceArgs,
} from "../scripts/maintenance/plan.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");

describe("maintenance command plan", () => {
  it("selects remote Cloudflare resources for direct connections", () => {
    const direct = cloudflareDirectConfig(`{"env":{"cloudflare":{"d1_databases":[{"binding":"DB","database_id":"db"}],"kv_namespaces":[{"binding":"CACHE","id":"kv"}],"r2_buckets":[{"binding":"STORAGE","bucket_name":"bucket"}]}}}`) as { env: { cloudflare: Record<string, { remote: boolean }[]> } };
    for (const key of ["d1_databases", "kv_namespaces", "r2_buckets"]) assert.equal(direct.env.cloudflare[key]![0]!.remote, true);
    assert.throws(() => cloudflareDirectConfig("{}"), /not configured/);
  });
  it("parses a database command and a cache key", () => {
    assert.deepEqual(parseMaintenanceArgs(["migrate", "remote:standalone", "--yes"], "db"), {
      action: "migrate",
      endpoint: "remote:standalone",
      yes: true,
    });
    assert.deepEqual(parseMaintenanceArgs(["--yes", "delete", "direct:container", "session"], "cache"), {
      action: "delete",
      endpoint: "direct:container",
      key: "session",
      yes: true,
    });
    assert.deepEqual(parseMaintenanceArgs(["local:container", "--yes"], "clean"), {
      endpoint: "local:container",
      yes: true,
    });
    assert.deepEqual(parseMaintenanceArgs([], "clean"), { yes: false });
  });

  it("rejects an unknown endpoint, a clear key, and an extra delete key", () => {
    assert.throws(() => parseMaintenanceArgs(["migrate", "cloudflare"], "db"), /Endpoint must be one of/);
    assert.throws(() => parseMaintenanceArgs(["clear", "direct:standalone", "demo"], "cache"), /Cache clear does not accept a key/);
    assert.throws(() => parseMaintenanceArgs(["delete", "direct:standalone", "one", "two"], "cache"), /Cache delete accepts one key/);
    assert.equal(parseMaintenanceArgs(["delete", "direct:standalone"], "cache").key, undefined);
    assert.throws(() => parseMaintenanceArgs(["local:standalone", "extra"], "clean"), /Unknown argument/);
    assert.equal(confirmMode({
      kind: "clean",
      place: "local",
      endpointFromArgs: true,
      yes: false,
    }), "yes");
    assert.equal(confirmMode({
      kind: "clean",
      place: "remote",
      endpointFromArgs: true,
      yes: false,
    }), "endpoint");
    assert.equal(confirmMode({
      kind: "clean",
      place: "direct",
      endpointFromArgs: true,
      yes: false,
    }), "none");
  });

  it("confirms remote and local writes, and skips a direct command-line write", () => {
    assert.equal(confirmMode({ kind: "db", action: "exec", place: "remote", endpointFromArgs: true, yes: false }), "endpoint");
    assert.deepEqual(parseMaintenanceArgs(["exec", "remote:standalone", "changes.ts", "--yes"], "db"), { action: "exec", endpoint: "remote:standalone", key: "changes.ts", yes: true });
    assert.equal(confirmMode({
      kind: "db",
      action: "migrate",
      place: "remote",
      endpointFromArgs: true,
      yes: false,
    }), "endpoint");
    assert.equal(confirmMode({
      kind: "db",
      action: "seed",
      place: "local",
      endpointFromArgs: true,
      yes: false,
    }), "yes");
    assert.equal(confirmMode({
      kind: "cache",
      action: "clear",
      place: "direct",
      endpointFromArgs: true,
      yes: false,
    }), "none");
    assert.equal(confirmMode({
      kind: "cache",
      action: "delete",
      place: "direct",
      endpointFromArgs: false,
      yes: false,
    }), "yes");
    assert.equal(confirmMode({
      kind: "db",
      action: "status",
      place: "remote",
      endpointFromArgs: false,
      yes: false,
    }), "none");
    assert.equal(confirmMode({
      kind: "db",
      action: "migrate",
      place: "remote",
      endpointFromArgs: false,
      yes: true,
    }), "none");
    assert.equal(confirmEndpointAccepted("remote:container", " remote:container "), true);
    assert.equal(confirmEndpointAccepted("remote:container", "yes"), false);
  });

  it("opens a sandbox, a direct file, and a remote bridge from the endpoint", () => {
    const fileEnv = {
      DATABASE_URL: "postgres://db.internal/sitenera",
      SERVICE_REMOTE_PROXY: "true",
      OPS_KEY: "0123456789abcdef0123456789abcdef",
      SERVICE_ORIGINS: "https://edge.example.com",
    };
    assert.equal(maintenanceEnvironment("local:standalone", fileEnv).DATABASE_URL, "");
    assert.equal(maintenanceEnvironment("local:standalone", fileEnv).SERVICE_REMOTE_PROXY, "false");
    assert.equal(maintenanceEnvironment("direct:standalone", fileEnv).DATABASE_URL, fileEnv.DATABASE_URL);
    assert.equal(maintenanceEnvironment("direct:standalone", fileEnv).SERVICE_REMOTE_PROXY, "false");
    assert.equal(maintenanceEnvironment("remote:container", fileEnv).SERVICE_REMOTE_PROXY, "true");
    assert.equal(maintenanceEnvironment("remote:container", fileEnv).REMOTE_SERVICE_ORIGIN, "https://edge.example.com");
    assert.throws(
      () => maintenanceEnvironment("remote:standalone", { SERVICE_ORIGINS: "https://edge.example.com" }),
      /OPS_KEY/,
    );
    assert.deepEqual(cloudflareProxyOptions("local"), {
      environment: "cloudflare",
      remoteBindings: false,
    });
    assert.deepEqual(cloudflareProxyOptions("direct"), { environment: "cloudflare" });
  });

  it("requires --yes before a non-interactive remote write", () => {
    const result = spawnSync(process.execPath, [
      "--import",
      "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/db/command.ts",
      "migrate",
      "remote:standalone",
    ], { cwd: projectRoot, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}`, /Pass --yes to write/);
  });

  it("gives Wrangler only the file token and restores the shell value", async () => {
    const previous = process.env.CLOUDFLARE_API_TOKEN;
    process.env.CLOUDFLARE_API_TOKEN = "shell-token";
    try {
      let seen: string | undefined;
      await withCloudflareApiToken(undefined, async () => {
        seen = process.env.CLOUDFLARE_API_TOKEN;
      });
      assert.equal(seen, undefined);
      assert.equal(process.env.CLOUDFLARE_API_TOKEN, "shell-token");
      await withCloudflareApiToken("file-token", async () => {
        seen = process.env.CLOUDFLARE_API_TOKEN;
      });
      assert.equal(seen, "file-token");
      assert.equal(process.env.CLOUDFLARE_API_TOKEN, "shell-token");
    } finally {
      if (previous === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = previous;
    }
  });

  it("prints usage when a non-interactive command omits the endpoint", () => {
    const result = spawnSync(process.execPath, [
      "--import",
      "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/db/command.ts",
    ], { cwd: projectRoot, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}`, /Usage: npm run db/);
  });
});
