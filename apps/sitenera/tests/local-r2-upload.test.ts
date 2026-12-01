import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("local R2 uploads stay in the simulated bucket and enforce permits, sizes, replay and multipart", async () => {
  const bundle = await build({
    stdin: { contents: `
      import {openR2Storage} from "./packages/platform/storage/r2.ts";
      import {localR2Environment,receiveLocalR2Upload} from "./packages/platform/storage/r2-local.ts";
      export default {async fetch(request,env) {
        const url=new URL(request.url); const local=localR2Environment(env,url.origin); const storage=openR2Storage(local);
        if(url.pathname==="/sign") { const input=await request.json(); return Response.json(await storage.signPut(input.key,60,{sizeBytes:5,contentType:"text/plain"})); }
        if(url.pathname==="/part") { const upload=await storage.createMultipart("multipart"); return Response.json({id:upload.uploadId,target:await storage.signUploadPart("multipart",upload.uploadId,1,60,5)}); }
        if(url.pathname==="/complete") { const input=await request.json(); await storage.completeMultipart("multipart",input.id,[{partNumber:1,etag:input.etag}]); return new Response("ok"); }
        return receiveLocalR2Upload(request,local);
      }};`, resolveDir: process.cwd() },
    bundle: true, write: false, format: "esm", platform: "browser", external: ["node:*"],
    alias: { "@platform": "./packages/platform" },
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, compatibilityDate: "2026-08-27", compatibilityFlags: ["nodejs_compat"], script: bundle.outputFiles[0]!.text, r2Buckets: ["STORAGE"], bindings: {
    APP_KEY: "local-test-secret-0123456789abcdef", S3_ENDPOINT: "https://remote.invalid", S3_BUCKET: "remote",
  } }));
  const json = async (path: string, body: unknown) => (await runtime.dispatchFetch(`http://localhost:3000${path}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<any>;
  try {
    const target = await json("/sign", {key:"local/file.txt"});
    assert.equal(new URL(target.url).origin,"http://localhost:3000");
    assert.equal(new URL(target.url).pathname,"/_/public/storage/local-upload");
    const preflight=await runtime.dispatchFetch(target.url,{method:"OPTIONS",headers:{origin:"http://localhost:3001"}});
    assert.equal(preflight.headers.get("access-control-allow-origin"),"http://localhost:3001");
    const send=(body:string)=>runtime.dispatchFetch(target.url,{method:"PUT",body});
    assert.equal((await send("longer")).status,400);
    assert.equal((await send("tiny")).status,400);
    const tampered=new URL(target.url);tampered.searchParams.set("signature","0".repeat(64));
    assert.equal((await runtime.dispatchFetch(tampered,{method:"PUT",body:"hello"})).status,403);
    const responses=await Promise.all([send("hello"),send("world")]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[204,412]);
    assert.equal((await send("again")).status,412);
    const bucket=await runtime.getR2Bucket("STORAGE");
    assert.ok(["hello","world"].includes(await (await bucket.get("local/file.txt"))!.text()));
    const part=await json("/part",{});
    assert.equal((await runtime.dispatchFetch(part.target.url,{method:"PUT",body:"tiny"})).status,400);
    const uploaded=await runtime.dispatchFetch(part.target.url,{method:"PUT",body:"valid"});
    assert.equal(uploaded.status,204);assert.ok(uploaded.headers.get("etag"));
    await jsonComplete(part.id,uploaded.headers.get("etag")!);
    assert.equal(await (await bucket.get("multipart"))!.text(),"valid");
    async function jsonComplete(id:string,etag:string) { const r=await runtime.dispatchFetch("http://localhost:3000/complete",{method:"POST",body:JSON.stringify({id,etag})});assert.equal(r.status,200); }
  } finally { await runtime.dispose(); }
});


test("local R2 permits expire at their timestamp and bind the size and multipart target", async (t) => {
  const { signLocalR2UploadTarget, verifyLocalR2UploadTarget } = await import("@platform/storage/r2-local-signature.ts");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T08:00:00Z") });
  const secret = "test-secret-0123456789abcdef0123456789";
  const now = Math.floor(Date.now() / 1000);
  const target = { key: "local/file", sizeBytes: 5, expiresAt: now + 60, uploadId: "upload", partNumber: 1 };
  const signature = await signLocalR2UploadTarget(target, secret);
  assert.equal(await verifyLocalR2UploadTarget(target, signature, secret), true);
  for (const changed of [{ ...target, sizeBytes: 6 }, { ...target, partNumber: 2 }, { ...target, uploadId: "another" }, { ...target, key: "other" }]) {
    assert.equal(await verifyLocalR2UploadTarget(changed, signature, secret), false);
  }
  const expired = { ...target, expiresAt: now };
  assert.equal(await verifyLocalR2UploadTarget(expired, await signLocalR2UploadTarget(expired, secret), secret), false);
});
