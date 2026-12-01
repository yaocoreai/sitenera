import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);

export async function startLocalS3() {
  const S3rver = require("s3rver");
  const directory = await mkdtemp(join(tmpdir(), "sitenera-s3-"));
  const server = new S3rver({
    address: "127.0.0.1",
    port: 0,
    directory,
    silent: true,
    vhostBuckets: false,
    configureBuckets: [{ name: "default" }],
  });
  const started = await server.run();
  const port = Number(started?.port ?? started?.address?.port);
  if (!Number.isInteger(port) || port < 1) throw new Error("S3 test server did not report a port");
  return {
    origin: `http://127.0.0.1:${port}`,
    bucket: "default",
    async close() {
      await server.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
