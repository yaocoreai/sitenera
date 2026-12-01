import assert from "node:assert/strict";
import test from "node:test";
import { admitNodeDocument, configureNodeDocumentAdmission, createDocumentAdmission } from "../src/service/node-document-admission.ts";

const signal = () => new AbortController().signal;

test("a streamed render holds its slot, and overload does not start the renderer", async () => {
  const admit = createDocumentAdmission(1, 1);
  const running = new AbortController();
  const closed = Promise.withResolvers<unknown>();
  const response = await admit(running.signal, async () => new Response(new ReadableStream({
    cancel: reason => closed.resolve(reason),
  }), { headers: [["set-cookie", "example=one"], ["set-cookie", "another=two"]] }));
  assert.equal(response.headers.getSetCookie().length, 2);
  const queued = admit(signal(), async () => new Response(null, { status: 204 }));
  const rejected = await admit(signal(), async () => assert.fail("overflow rendered"));
  assert.equal(rejected.status, 503);
  assert.equal(rejected.headers.get("cache-control"), "no-store");
  assert.equal(rejected.headers.get("retry-after"), "1");
  running.abort("client disconnected");
  assert.equal(await closed.promise, "client disconnected");
  assert.equal((await queued).status, 204);
});

test("queued renders can abort or expire, and a rendering error frees capacity", async () => {
  const admit = createDocumentAdmission(1, 1, 10);
  const render = Promise.withResolvers<Response>();
  const first = admit(signal(), () => render.promise);
  const queuedSignal = new AbortController();
  const cancelled = admit(queuedSignal.signal, async () => assert.fail("an aborted request rendered"));
  queuedSignal.abort();
  assert.equal((await cancelled).status, 503);
  const timeout = await admit(signal(), async () => assert.fail("an expired request rendered"));
  assert.equal(timeout.status, 503);

  render.reject(new Error("render failed"));
  await assert.rejects(first, /render failed/);
  const remaining = await admit(signal(), async () => new Response("complete"));
  assert.equal(await remaining.text(), "complete");
  assert.equal((await admit(signal(), async () => new Response(null, { status: 204 }))).status, 204);
});

test("Node defaults to one renderer with a bounded FIFO queue and accepts explicit overrides", async () => {
  const boot = await import(new URL("../src/service/node-document-admission.ts?boot", import.meta.url).href) as {
    configureNodeDocumentAdmission: typeof configureNodeDocumentAdmission;
  };
  boot.configureNodeDocumentAdmission(undefined);
  const first = await admitNodeDocument(signal(), async () => new Response(new ReadableStream()));
  const started: number[] = [];
  const order = Array.from({ length: 128 }, (_, index) => index);
  const queued = order.map(index => admitNodeDocument(signal(), async () => {
    started.push(index);
    return new Response(null, { status: 204 });
  }));
  assert.equal((await admitNodeDocument(signal(), async () => assert.fail("overflow rendered"))).status, 503);
  assert.deepEqual(started, []);
  await first.body?.cancel();
  assert.ok((await Promise.all(queued)).every(response => response.status === 204));
  assert.deepEqual(started, order);
  configureNodeDocumentAdmission(1, 0);
  const withoutQueue = await admitNodeDocument(signal(), async () => new Response(new ReadableStream()));
  assert.equal((await admitNodeDocument(signal(), async () => assert.fail("overflow rendered"))).status, 503);
  await withoutQueue.body?.cancel();
  configureNodeDocumentAdmission(0);
  const open = await admitNodeDocument(signal(), async () => new Response(new ReadableStream()));
  assert.equal((await admitNodeDocument(signal(), async () => new Response(null, { status: 204 }))).status, 204);
  await open.body?.cancel();
});
