import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { cleanLocalRuntime } from "../scripts/clean/local.ts";

describe("clean local runtime", () => {
  it("removes sqlite, file cache, duckdb, and local s3, and leaves other runtime files", async () => {
    const root = await mkdtemp(join(tmpdir(), "sitenera-clean-local-"));
    try {
      const sqlite = join(root, "packages/platform/runtime/sqlite");
      const cache = join(root, "packages/platform/runtime/cache/ab");
      const duckdb = join(root, "packages/platform/runtime/duckdb");
      const storage = join(root, "packages/platform/runtime/s3/default");
      const other = join(root, "packages/platform/runtime/other");
      await mkdir(sqlite, { recursive: true });
      await mkdir(cache, { recursive: true });
      await mkdir(duckdb, { recursive: true });
      await mkdir(storage, { recursive: true });
      await mkdir(other, { recursive: true });
      await writeFile(join(sqlite, "default.sqlite"), "db");
      await writeFile(join(sqlite, "default.sqlite-wal"), "wal");
      await writeFile(join(cache, "file.json"), "{}");
      await writeFile(join(duckdb, "telemetry.duckdb"), "duck");
      await writeFile(join(duckdb, "telemetry.duckdb.wal"), "wal");
      await writeFile(join(storage, "object"), "file");
      await writeFile(join(other, "keep"), "keep");

      assert.deepEqual(await cleanLocalRuntime(root), [
        { path: "packages/platform/runtime/sqlite", removed: true },
        { path: "packages/platform/runtime/cache", removed: true },
        { path: "packages/platform/runtime/duckdb", removed: true },
        { path: "packages/platform/runtime/s3", removed: true },
      ]);
      await assert.rejects(lstat(sqlite));
      await assert.rejects(lstat(join(root, "packages/platform/runtime/cache")));
      await assert.rejects(lstat(duckdb));
      await assert.rejects(lstat(join(root, "packages/platform/runtime/s3")));
      assert.equal(await readFile(join(other, "keep"), "utf8"), "keep");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports missing directories as already clean", async () => {
    const root = await mkdtemp(join(tmpdir(), "sitenera-clean-local-"));
    try {
      assert.deepEqual(await cleanLocalRuntime(root), [
        { path: "packages/platform/runtime/sqlite", removed: false },
        { path: "packages/platform/runtime/cache", removed: false },
        { path: "packages/platform/runtime/duckdb", removed: false },
        { path: "packages/platform/runtime/s3", removed: false },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a symlink before deleting any directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "sitenera-clean-local-"));
    const outside = await mkdtemp(join(tmpdir(), "sitenera-clean-local-outside-"));
    try {
      await writeFile(join(outside, "keep"), "keep");
      await mkdir(join(root, "packages/platform/runtime"), { recursive: true });
      await symlink(outside, join(root, "packages/platform/runtime/sqlite"));
      const cache = join(root, "packages/platform/runtime/cache");
      const duckdb = join(root, "packages/platform/runtime/duckdb");
      const storage = join(root, "packages/platform/runtime/s3/default");
      await mkdir(cache, { recursive: true });
      await mkdir(duckdb, { recursive: true });
      await mkdir(storage, { recursive: true });
      await writeFile(join(cache, "keep.json"), "{}");
      await writeFile(join(duckdb, "telemetry.duckdb"), "duck");
      await writeFile(join(storage, "object"), "file");

      await assert.rejects(() => cleanLocalRuntime(root), /Refusing to remove a link: packages\/platform\/runtime\/sqlite/);
      assert.equal(await readFile(join(outside, "keep"), "utf8"), "keep");
      assert.equal(await readFile(join(cache, "keep.json"), "utf8"), "{}");
      assert.equal(await readFile(join(duckdb, "telemetry.duckdb"), "utf8"), "duck");
      assert.equal(await readFile(join(storage, "object"), "utf8"), "file");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
