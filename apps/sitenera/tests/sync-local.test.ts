import assert from "node:assert/strict";
import { it } from "node:test";
import { runLocalSync } from "../scripts/sync/local-workflow.ts";
import { rowDifferences } from "../scripts/sync/verify-local.ts";

const stages = ["pause", "backup", "sync", "cache", "verify", "resume"] as const;

for (const failed of [undefined, "sync", "verify"] as const) {
  it(`runs local sync in order and restores services after ${failed ?? "success"}`, async () => {
    const calls: string[] = [];
    const steps = Object.fromEntries(stages.map(stage => [stage, async () => {
      calls.push(stage);
      if (stage === failed) throw new Error("network or data error");
    }])) as Parameters<typeof runLocalSync>[0];
    if (failed) {
      await assert.rejects(runLocalSync(steps), failed === "sync"
        ? /Full database sync: network or data error/
        : /Verify database: network or data error/);
      assert.deepEqual(calls, [...stages.slice(0, stages.indexOf(failed) + 1), "resume"]);
    } else {
      await runLocalSync(steps);
      assert.deepEqual(calls, stages);
    }
  });
}

it("reports both operation and restart errors", async () => {
  const ok = () => {};
  await assert.rejects(runLocalSync({
    pause: ok, backup: ok, sync: ok, cache: ok,
    verify() { throw new Error("table differs"); },
    resume() { throw new Error("port failed"); },
  }), (error: AggregateError) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /Verify database: table differs/);
    assert.match(error.message, /Restore local services: port failed/);
    return true;
  });
});

it("compares all fields and preserves duplicates, nulls and large integers", () => {
  const columns = [{ name: "id", type: "BIGINT" }, { name: "data", type: "TEXT" }];
  const source = [{ id: "9007199254740993", data: null }, { id: "1", data: "a" }, { id: "1", data: "a" }];
  const match = [{ id: 1n, data: "a" }, { id: 9007199254740993n, data: null }, { id: 1n, data: "a" }];
  assert.deepEqual(rowDifferences(source, match, columns), { missing: 0, extra: 0 });
  assert.deepEqual(rowDifferences(source, [...match.slice(0, 2), { id: 1n, data: "b" }], columns), { missing: 1, extra: 1 });
});

it("holds the development control socket until maintenance ends", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pauseDevSuite } = await import("../scripts/dev/restart.ts");
  const root = await mkdtemp(join(tmpdir(), "sync-control-"));
  let release: (() => Promise<void>) | undefined;
  try {
    let stopped = false;
    release = await pauseDevSuite(root, () => { stopped = true; });
    assert.equal(stopped, false);
    await assert.rejects(pauseDevSuite(root, () => assert.fail("wrong supervisor")), /synchronization is in progress/);
    await release();
    release = await pauseDevSuite(root, () => assert.fail("stale control socket"));
  } finally {
    await release?.();
    await rm(root, { recursive: true, force: true });
  }
});
