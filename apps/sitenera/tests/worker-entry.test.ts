import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { projectRootFrom } from "../scripts/worker/root.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");

describe("worker entry root", () => {
  it("finds the repository from the source entry and both bundled worker paths", async () => {
    assert.equal(await projectRootFrom(resolve(projectRoot, "apps/sitenera/scripts/worker")), projectRoot);
    assert.equal(
      await projectRootFrom(resolve(projectRoot, "deploy/standalone/sitenera/worker")),
      projectRoot,
    );
    assert.equal(
      await projectRootFrom(resolve(projectRoot, "deploy/container/sitenera/dist/worker")),
      projectRoot,
    );
  });

  it("stops at the nearest package.json when the image root is not the filesystem root", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-worker-root-"));
    const imageRoot = join(directory, "app");
    const workerDir = join(imageRoot, "dist/worker");
    try {
      await mkdir(workerDir, { recursive: true });
      await writeFile(join(directory, "package.json"), "{}\n");
      await writeFile(join(imageRoot, "package.json"), "{}\n");
      assert.equal(await projectRootFrom(workerDir), imageRoot);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});