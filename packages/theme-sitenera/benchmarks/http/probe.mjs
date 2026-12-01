import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request, Agent } from "node:http";
import { performance } from "node:perf_hooks";
import { readFile } from "node:fs/promises";

const [wordpressUrl, siteneraUrl, fixturePath] = process.argv.slice(2);
assert.ok(wordpressUrl && siteneraUrl && fixturePath, "Provide the two HTTP URLs and the original HTML file.");

const targets = {
  wordpress: { address: wordpressUrl, marker: "x-page-cache", expect: "HIT" },
  sitenera: { address: siteneraUrl, marker: "x-sitenera-static-document", expect: "MEMORY" },
};
const fixture = await readFile(fixturePath);
const fixtureDigest = createHash("sha256").update(fixture).digest("hex");
const agent = new Agent({ keepAlive: true });
const samples = { wordpress: [], sitenera: [] };

function read(target) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = request(target.address, { agent, headers: { "accept-encoding": "identity" }, timeout: 8_000 }, (response) => {
      const ttfb = performance.now() - start;
      const digest = createHash("sha256");
      let size = 0;
      response.on("data", (chunk) => { size += chunk.length; digest.update(chunk); });
      response.on("error", reject);
      response.on("end", () => resolve({
        ttfb, total: performance.now() - start, size, digest: digest.digest("hex"),
        state: response.headers[target.marker], status: response.statusCode,
      }));
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("HTTP request timed out")));
    req.end();
  });
}

try {
  for (const target of Object.values(targets)) {
    let result;
    for (let attempts = 0; attempts < 5; attempts++) {
      result = await read(target);
      if (result.state === target.expect) break;
    }
    assert.equal(result?.state, target.expect);
  }
  for (let i = 0; i < 30; i++) {
    const keys = i % 2 === 0 ? ["wordpress", "sitenera"] : ["sitenera", "wordpress"];
    for (const key of keys) {
      const result = await read(targets[key]);
      assert.equal(result.status, 200);
      assert.equal(result.digest, fixtureDigest, key + " returned different HTML");
      assert.equal(result.state, targets[key].expect, key + " did not serve its intended path");
      samples[key].push({ ttfbMs: result.ttfb, totalMs: result.total, bytes: result.size, source: result.state });
    }
  }
  console.log(JSON.stringify({ fixture: { bytes: fixture.length, sha256: fixtureDigest }, samples }, null, 2));
} finally {
  agent.destroy();
}
