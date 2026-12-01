import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createR2Storage } from "@platform/storage/r2.ts";
import { openRemoteObjectStorage } from "@platform/storage/remote.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { resolveServiceAppContext } from "@sitenera/service/scope.ts";
import type { ObjectStorage } from "@service/common/storage/contracts.ts";
import { syncObjectByteLimit } from "../scripts/sync/plan.ts";
import { replaceFiles } from "../scripts/sync/run.ts";

it("copies a large object through the signed bridge into R2 without changing its contents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sync-r2-bridge-"));
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, compatibilityDate: "2026-08-27", script: "export default { fetch() { return new Response('ok') } }", r2Buckets: ["STORAGE"] }));
  let closeDatabase: (() => Promise<void>) | undefined;
  try {
    const bucket = await runtime.getR2Bucket("STORAGE");
    const target = createR2Storage(bucket as unknown as Parameters<typeof createR2Storage>[0]);
    const opsKey = "o".repeat(32);
    const host = { deployment: "standalone" as const, mode: "test" as const, environment: {
      APP_KEY: "a".repeat(32), OPS_KEY: opsKey, DATABASE_FILE: join(directory, "db.sqlite"), CACHE_DIR: join(directory, "cache"), __OBJECT_STORAGE__: target,
    } };
    closeDatabase = async () => { await (await resolveServiceAppContext(host).database()).close?.(); };
    const remote = openRemoteObjectStorage({ OPS_KEY: opsKey, REMOTE_SERVICE_ORIGIN: "https://sync.example", __REMOTE_BRIDGE_FETCH__: (input: RequestInfo | URL, init?: RequestInit) => handleServiceRequest(new Request(input, init), host) });
    const size = syncObjectByteLimit + 1;
    const source = { async get(key: string) {
      let remaining = size;
      return { key, size, contentType: "application/octet-stream", body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!remaining) return controller.close();
          const count = Math.min(1024 * 1024, remaining);
          remaining -= count;
          controller.enqueue(new Uint8Array(count).fill(17));
        },
      }) };
    } } as ObjectStorage;
    await replaceFiles(source, remote, [{ key: "large.bin", size }], "incremental", () => {});
    const saved = await bucket.get("large.bin");
    assert.ok(saved);
    assert.equal(saved.size, size);
    const actual = createHash("sha256").update(Buffer.from(await saved.arrayBuffer())).digest("hex");
    const expected = createHash("sha256").update(Buffer.alloc(size, 17)).digest("hex");
    assert.equal(actual, expected);
  } finally { await closeDatabase?.(); await runtime.dispose(); await rm(directory, { recursive: true, force: true }); }
});
