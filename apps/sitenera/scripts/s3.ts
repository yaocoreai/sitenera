import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readLocalS3Process } from "@platform/environment/read.ts";
import { detailText, log } from "@platform/log/index.ts";

const require = createRequire(import.meta.url);
const S3rver = require("s3rver");
const root = fileURLToPath(new URL("../../..", import.meta.url));
const config = readLocalS3Process(process.env);
const directory = resolve(root, config.dataDir);
const storageOrigin = new URL(config.origin);
if (storageOrigin.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(storageOrigin.hostname)) {
  throw new Error("STORAGE_ORIGIN must be a local HTTP origin");
}
const port = Number(storageOrigin.port || 80);
await mkdir(directory, { recursive: true });

const server = new S3rver({
  address: "127.0.0.1",
  port,
  directory,
  silent: !config.logRequests,
  vhostBuckets: false,
  configureBuckets: [{ name: config.bucket, configs: [corsConfiguration(config.corsOrigins)] }],
});
await server.run();
log.info({
  module: "storage",
  feature: "s3",
  message: detailText({ origin: storageOrigin.origin, bucket: config.bucket, directory }),
});

let closing = false;
async function close(signal?: string) {
  if (closing) return;
  closing = true;
  await server.close();
  process.exitCode = signal ? 0 : process.exitCode;
}
process.once("SIGINT", () => void close("SIGINT"));
process.once("SIGTERM", () => void close("SIGTERM"));

function corsConfiguration(origins: readonly string[]) {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration>${origins
      .map(
        (origin) =>
          `<CORSRule><AllowedOrigin>${origin}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>POST</AllowedMethod><AllowedMethod>DELETE</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader></CORSRule>`,
      )
      .join("")}</CORSConfiguration>`,
  );
}
