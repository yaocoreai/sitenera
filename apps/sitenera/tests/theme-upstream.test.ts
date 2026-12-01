import assert from "node:assert/strict";
import test from "node:test";
import { readStorageAddress } from "../../../packages/platform/theme/call.ts";
import { hostLookup, privateAddress } from "../../../packages/platform/http/upstream.ts";

test("theme upstream fetch skips private hosts and redirects", async (t) => {
  const resolved = await hostLookup.addresses("localhost");
  assert.ok(resolved?.some((address) => privateAddress(address)));

  let lookedUp: readonly string[] | undefined = ["93.184.216.34"];
  t.mock.method(hostLookup, "addresses", async () => lookedUp);

  const original = globalThis.fetch;
  const calls: { url: string; redirect: RequestRedirect | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, redirect: init?.redirect });
    if (url === "https://cdn.example/file.txt") {
      return new Response("public-file", { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
  }) as typeof fetch;
  try {
    const blocked = [
      "http://127.0.0.1/latest",
      "http://127.1/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://169.254.169.254/latest",
      "http://10.1.2.3/",
      "http://192.168.1.1/",
      "http://172.16.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://localhost/admin",
      "https://user:pass@cdn.example/file.txt",
    ];
    for (const address of blocked) {
      assert.equal(await readStorageAddress(undefined, address), undefined, address);
    }
    assert.equal(calls.length, 0);

    lookedUp = ["10.0.0.1", "93.184.216.34"];
    assert.equal(await readStorageAddress(undefined, "https://cdn.example/secret"), undefined);
    assert.equal(calls.length, 0);

    lookedUp = [];
    assert.equal(await readStorageAddress(undefined, "https://cdn.example/missing"), undefined);
    assert.equal(calls.length, 0);

    lookedUp = ["93.184.216.34"];
    const redirected = await readStorageAddress(undefined, "https://cdn.example/jump");
    assert.equal(redirected, undefined);
    assert.deepEqual(calls, [{ url: "https://cdn.example/jump", redirect: "manual" }]);

    const body = await readStorageAddress(undefined, "https://cdn.example/file.txt");
    assert.equal(body?.status, 200);
    assert.equal(await body?.text(), "public-file");
    assert.equal(calls.at(-1)?.redirect, "manual");
  } finally {
    globalThis.fetch = original;
  }
});

test("theme reads a file on the configured storage origin", async () => {
  const previous = {
    STORAGE_ORIGIN: process.env.STORAGE_ORIGIN,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    SERVICE_DEPLOYMENT: process.env.SERVICE_DEPLOYMENT,
  };
  process.env.STORAGE_ORIGIN = "http://127.0.0.1:3002";
  process.env.S3_BUCKET = "default";
  process.env.S3_FORCE_PATH_STYLE = "true";
  process.env.SERVICE_DEPLOYMENT = "standalone";
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(input instanceof Request ? input.url : String(input));
    return new Response("bytes", { status: 200, headers: { "content-type": "image/webp" } });
  }) as typeof fetch;
  try {
    const response = await readStorageAddress(undefined, "http://127.0.0.1:3002/default/image/hours.webp");
    assert.equal(response?.status, 200);
    assert.equal(await response?.text(), "bytes");
    assert.deepEqual(calls, ["http://127.0.0.1:3002/default/image/hours.webp"]);
    assert.equal(await readStorageAddress(undefined, "http://127.0.0.1/admin"), undefined);
    assert.deepEqual(calls, ["http://127.0.0.1:3002/default/image/hours.webp"]);
  } finally {
    globalThis.fetch = original;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
