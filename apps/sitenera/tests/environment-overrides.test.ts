import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSuitePlan, loadSuiteEnvFile, loadTargetEnvFile, resolveOpsPublicStorageBase } from "../scripts/dev/suite.ts";
import { loadTargetEnv } from "../scripts/maintenance/environment.ts";

test("Cloudflare development aligns Admin and Worker origins with Wrangler's local variables", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cloudflare-dev-origins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const defaults = "http://localhost:3000,http://localhost:3001";
  const custom = "http://127.0.0.1:3310,http://127.0.0.1:3311";
  await writeFile(join(root, ".env.cloudflare"), `SERVICE_ORIGINS=${defaults}\n`);
  await writeFile(join(root, ".dev.vars"), "SERVICE_ORIGINS=http://localhost:4000\n");
  await writeFile(join(root, ".dev.vars.cloudflare"), `SERVICE_ORIGINS=${custom}\nAPP_KEY=fixture-only\n`);
  const fileEnv = await loadSuiteEnvFile(root, "dev", "cloudflare");
  assert.equal(fileEnv.SERVICE_ORIGINS, custom);
  assert.equal(fileEnv.APP_KEY, undefined);
  const plan = buildSuitePlan({ mode: "dev", target: "cloudflare", fileEnv, processEnv: {} });
  assert.equal(plan.processes.find(({ name }) => name === "web")?.env.SERVICE_ORIGINS, custom);
  assert.equal(plan.processes.find(({ name }) => name === "admin")?.env.SERVICE_ORIGINS, custom.split(",")[0]);
  const shellOverride = buildSuitePlan({ mode: "dev", target: "cloudflare", fileEnv, processEnv: { SERVICE_ORIGINS: defaults } });
  assert.equal(shellOverride.env.SERVICE_ORIGINS, defaults);
  assert.equal((await loadSuiteEnvFile(root, "ops", "cloudflare")).SERVICE_ORIGINS, defaults);
});

test("development and maintenance share optional local secret overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "environment-overrides-"));
  try {
    await writeFile(join(root, ".env.cloudflare"), "APP_NAME=example\nSERVICE_ORIGINS=https://site.example\n");
    assert.equal((await loadTargetEnv(root, "cloudflare")).APP_NAME, "example");
    await writeFile(join(root, ".env.cloudflare.local"), `OPS_KEY=${"o".repeat(32)}\nAPP_NAME=local-example\n`);
    const development = await loadTargetEnvFile(root, "cloudflare");
    assert.equal((await loadTargetEnvFile(root, "cloudflare", false)).APP_NAME, "example");
    const maintenance = await loadTargetEnv(root, "cloudflare");
    assert.deepEqual(development, maintenance);
    assert.equal(development.APP_NAME, "local-example");
    assert.equal(development.SERVICE_ORIGINS, "https://site.example");
    await writeFile(join(root, ".env.standalone"), "NODE_ENV=production\nSERVICE_ORIGINS=https://prod.example\n");
    await writeFile(join(root, ".env.standalone.local"), "SERVICE_ORIGINS=http://127.0.0.1:3000,http://127.0.0.1:3001\n");
    const standalone = await loadTargetEnvFile(root, "standalone");
    const devPlan = buildSuitePlan({ mode: "dev", target: "standalone", fileEnv: standalone, processEnv: {} });
    assert.equal(standalone.NODE_ENV, "production");
    assert.equal(standalone.SERVICE_ORIGINS, "http://127.0.0.1:3000,http://127.0.0.1:3001");
    assert.equal(devPlan.env.NODE_ENV, "development");
    assert.equal(devPlan.env.SERVICE_ORIGINS, "http://127.0.0.1:3000,http://127.0.0.1:3001");
    assert.equal(devPlan.processes.find((item) => item.name === "admin")?.env.SERVICE_ORIGINS, "http://127.0.0.1:3000");
    assert.equal(devPlan.processes.find((item) => item.name === "web")?.env.NODE_ENV, "development");
    assert.equal(buildSuitePlan({ mode: "ops", target: "cloudflare", fileEnv: development }).remoteOrigin, "https://site.example");
    assert.equal(buildSuitePlan({ mode: "ops", target: "cloudflare", fileEnv: development, processEnv: { APP_NAME: "shell" } }).env.APP_NAME, "shell");
    await rm(join(root, ".env.cloudflare.local"));
    await mkdir(join(root, ".env.cloudflare.local"));
    await assert.rejects(loadTargetEnvFile(root, "cloudflare"));
    await assert.rejects(loadTargetEnv(root, "cloudflare"));
    await rm(join(root, ".env.cloudflare"));
    await assert.rejects(loadTargetEnv(root, "cloudflare"), /Environment file is missing/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("OPS resolves reported, absent and legacy public storage bases for the connected site", async () => {
  const root = await mkdtemp(join(tmpdir(), "ops-storage-"));
  const ping = { deployment: "container", appName: "target", databases: ["default"] };
  const site = "https://site.example";
  try {
    await writeFile(join(root, ".env.standalone"), `SERVICE_ORIGINS=${site},https://alias.example\nSTORAGE_ORIGIN=https://assets.example\nS3_BUCKET=images\n`);
    await writeFile(join(root, ".env.standalone.local"), "STORAGE_ORIGIN=http://localhost:3002\n");
    assert.equal(await resolveOpsPublicStorageBase(root, "standalone", site, ping), "https://assets.example/images");
    assert.equal(await resolveOpsPublicStorageBase(root, "standalone", "https://alias.example", ping), "https://assets.example/images");
    assert.equal(await resolveOpsPublicStorageBase(root, "standalone", "https://other.example", ping), undefined);
    for (const target of ["standalone", "container", "cloudflare"] as const) {
      assert.equal(await resolveOpsPublicStorageBase(root, target, site, { ...ping, publicStorageBase: null }), undefined);
      assert.equal(await resolveOpsPublicStorageBase(root, target, site, { ...ping, publicStorageBase: "https://cdn.example/a/" }), "https://cdn.example/a");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
