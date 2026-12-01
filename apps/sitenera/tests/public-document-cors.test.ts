import assert from "node:assert/strict";
import { test } from "node:test";
import { publicDocumentCors } from "../src/public-document-cors.ts";

const admin = "https://admin.example.com";
const target = new URL("https://www.example.com/vi-vn/product/example");
const headers = { Origin: admin, Accept: "text/html, application/xhtml+xml" };

test("exposes a public document result to the configured admin without changing the cached response", async () => {
  const source = new Response("Not found", { status: 404, headers: { vary: "Accept-Encoding", "x-sitenera-edge-cache": "MISS" } });
  const result = publicDocumentCors(new Request(target, { headers }), target, source, [admin]);
  assert.equal(result.status, 404);
  assert.equal(result.headers.get("access-control-allow-origin"), admin);
  assert.equal(result.headers.get("access-control-allow-credentials"), null);
  assert.equal(result.headers.get("access-control-expose-headers"), "x-sitenera-edge-cache");
  assert.equal(result.headers.get("vary"), "Accept-Encoding, Origin");
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(source.headers.get("access-control-allow-origin"), null);
  assert.equal(await result.text(), "Not found");
});

test("leaves ordinary requests and non-public routes outside the Admin document CORS policy", () => {
  const source = new Response("response");
  const requests = [
    new Request(target),
    new Request(target, { headers: { ...headers, Origin: "https://other.example.com" } }),
    new Request(target, { headers: { ...headers, Accept: "text/html" } }),
    new Request(target, { headers, method: "POST" }),
    ...["/_preview_", "/_/admin/session", "/storage/example"].map(path => new Request(new URL(path, target), { headers })),
  ];
  for (const request of requests) {
    assert.equal(publicDocumentCors(request, new URL(request.url), source, [admin]), source);
  }
});
