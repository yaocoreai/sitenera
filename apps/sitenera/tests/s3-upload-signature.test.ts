import assert from "node:assert/strict";
import test from "node:test";
import { SignatureV4 } from "@smithy/signature-v4";
import { Sha256 } from "@smithy/core/checksum";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createS3UploadSigner } from "@platform/storage/s3-upload-signature.ts";
import { readR2Upload } from "@platform/environment/read.ts";

const config = {
  endpoint: "https://account.r2.cloudflarestorage.com",
  publicEndpoint: "https://account.r2.cloudflarestorage.com",
  region: "auto", bucket: "private", accessKeyId: "test-key", secretAccessKey: "test-secret",
  forcePathStyle: true,
};
const date = new Date("2026-11-10T08:09:10Z");

async function referenceSignature(target: { url: string; headers?: Readonly<Record<string, string>> }, size: number, expires: number) {
  const url = new URL(target.url);
  const query = Object.fromEntries([...url.searchParams].filter(([key]) => !key.startsWith("X-Amz-")));
  const headers = { ...target.headers, host: url.host, "content-length": String(size) };
  const signer = new SignatureV4({ credentials: config, region: "auto", service: "s3", sha256: Sha256, uriEscapePath: false });
  const signed = await signer.presign({
    method: "PUT", protocol: url.protocol, hostname: url.hostname, path: url.pathname,
    headers, query, body: new ReadableStream(),
  }, {
    signingDate: date, expiresIn: expires,
    signableHeaders: new Set(Object.keys(headers)), unhoistableHeaders: new Set(Object.keys(headers)),
  });
  return signed.query!["X-Amz-Signature"];
}

test("browser upload signatures match the AWS signer across paths, headers, multipart and addressing styles", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: date });
  for (const forcePathStyle of [true, false]) {
    const signer = createS3UploadSigner({ ...config, forcePathStyle });
    for (const key of ["image.png", "folder/\u4e2d\u6587 space+%?#.png", "folder/!()'*file", "folder//file", "folder/%2E%2E/a%2Fb"]) {
      const target = await signer.signPut!(key, 60, { sizeBytes: 5, contentType: "text/plain", metadata: { Purpose: "a  b", Label: "a\u00a0b" } });
      const path = new URL(target.url).pathname;
      assert.equal(decodeURIComponent(forcePathStyle ? path.slice(`/private/`.length) : path.slice(1)), key);
      assert.equal(new URL(target.url).searchParams.get("X-Amz-Signature"), await referenceSignature(target, 5, 60));
      assert.equal(target.headers?.["if-none-match"], "*");
      assert.equal(target.headers?.host, undefined);
      assert.equal(target.headers?.["content-length"], undefined);
      const part = await signer.signUploadPart!(key, "upload+/= ID", 2, 60, 5);
      assert.equal(new URL(part.url).searchParams.get("X-Amz-Signature"), await referenceSignature(part, 5, 60));
      assert.equal(part.headers?.["if-none-match"], undefined);
    }
    for (const key of ["", ".", "..", "folder/../other.png", "folder/./file", "../private/file"]) {
      await assert.rejects(signer.signPut!(key, 60), /object key/);
      await assert.rejects(signer.signUploadPart!(key, "upload-id", 1, 60, 5), /object key/);
    }
    const capped = await signer.signPut!("key", 604801, { sizeBytes: 5 });
    assert.equal(new URL(capped.url).searchParams.get("X-Amz-Signature"), await referenceSignature(capped, 5, 604800));
    for (const expires of [0, -1, NaN, Infinity, 0.5]) await assert.rejects(signer.signPut!("key", expires), /expiry/);
  }
});

test("blank R2 regions use auto and incomplete signing credentials fail explicitly", () => {
  const env = { S3_ENDPOINT: config.endpoint, S3_BUCKET: config.bucket, S3_ACCESS_KEY_ID: config.accessKeyId, S3_SECRET_ACCESS_KEY: config.secretAccessKey };
  assert.equal(readR2Upload({ ...env, S3_REGION: "  " })?.region, "auto");
  assert.throws(() => readR2Upload({ ...env, S3_SECRET_ACCESS_KEY: "" }), /S3_SECRET_ACCESS_KEY/);
});

test("the upload signer runs in Workers without Node SDK initialization", async () => {
  const bundle = await build({
    stdin: { contents: `import {createS3UploadSigner} from "./packages/platform/storage/s3-upload-signature.ts"; export default {async fetch() { return Response.json(await createS3UploadSigner(${JSON.stringify(config)}).signPut("test.png", 60, {sizeBytes: 5})); }};`, resolveDir: process.cwd() },
    bundle: true, write: false, format: "esm", platform: "browser",
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, compatibilityDate: "2026-08-27", script: bundle.outputFiles[0]!.text }));
  try {
    const response = await runtime.dispatchFetch("https://site.test");
    assert.equal(response.status, 200);
    const target = await response.json() as { url: string };
    assert.equal(new URL(target.url).hostname, "account.r2.cloudflarestorage.com");
    assert.match(new URL(target.url).searchParams.get("X-Amz-Signature")!, /^[a-f0-9]{64}$/);
  } finally { await runtime.dispose(); }
});
