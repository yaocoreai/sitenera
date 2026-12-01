import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { buildStaticDocumentRelease, serveStaticDocument } from "../../../apps/sitenera/src/service/static-document-release.ts";
const folder = process.argv[2];
assert.ok(folder, "Provide a directory containing identity.html and gzip.html.");
const original = await readFile(join(folder, "identity.html"));
const wordpressGzip = await readFile(join(folder, "gzip.html"));
assert.ok(gunzipSync(wordpressGzip).equals(original), "The two input responses must contain identical decoded HTML.");
const wordpress = { identity: original.length, gzip: wordpressGzip.length };
const sitenera = [];
for (const memory of [false, true]) for (const representation of ["identity", "gzip"]) {
  const records = new Map();
  const reads = [];
  let edgeOpens = 0;
  const bucket = {
    async get(key) {
      reads.push(key);
      const saved = records.get(key);
      return saved ? { ...saved, size: saved.bytes.byteLength, body: new Response(saved.bytes).body } : null;
    },
    async put(key, body, options) {
      const record = { bytes: await new Response(body).arrayBuffer(), etag: crypto.randomUUID(), customMetadata: options.customMetadata };
      records.set(key, record);
      return record;
    },
    async delete(key) { records.delete(key); },
    async list() { return { objects: [], truncated: false }; },
  };
  const url = new URL("https://site.example/elementor");
  const env = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: url.href,
    ...(memory ? { CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: 5000, CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: 30000 } : {}),
  };
  assert.ok(await buildStaticDocumentRelease(bucket, url, "elementor-fixture", async () => true, async () => new Response(original, {
    headers: { "content-type": "text/html; charset=utf-8", "x-sitenera-edge-cache": "HIT" },
  })));
  for (const requestNumber of [1, 2]) {
    reads.length = 0;
    edgeOpens = 0;
    const request = Object.assign(new Request(url, { headers: { "accept-encoding": representation } }), { cf: { country: "US" } });
    const response = await serveStaticDocument(request, env, undefined, async () => { edgeOpens++; return undefined; });
    const bytes = Buffer.from(await response.arrayBuffer());
    const source = response.headers.get("x-sitenera-static-document");
    const hot = memory && requestNumber === 2;
    assert.equal(response.status, 200);
    const decoded = representation === "gzip" ? gunzipSync(bytes) : bytes;
    assert.ok(decoded.equals(original), "Sitenera must deliver the same decoded HTML.");
    assert.equal(reads.length, hot ? 0 : 2);
    assert.equal(edgeOpens, hot ? 0 : 1);
    assert.equal(source, hot ? "MEMORY" : "MISS");
    sitenera.push({ memory, representation, requestNumber, bytes: bytes.length, source, r2Reads: reads.length, edgeOpens });
  }
}
console.log(JSON.stringify({ wordpress, sitenera }, null, 2));
