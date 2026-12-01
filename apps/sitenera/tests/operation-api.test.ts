import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("operation CLI negotiates streaming and handles output failures before and after dispatch", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-operation-api-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "scripts"));
  await mkdir(join(directory, "generated"));
  const script = join(directory, "scripts", "api.mjs");
  await copyFile(new URL("../../../.agents/skills/operation/scripts/api.mjs", import.meta.url), script);
  const path = "/_/admin/cms-file/create";
  const assistantPath = "/_/admin/ai/assistant-chat";
  const ticketPath = "/_/admin/admin-assistant/ticket";
  const challenge = "00000000-0000-4000-8000-000000000001";
  const requestBody = { content: { "application/json": {} } };
  await writeFile(join(directory, "generated", "admin-openapi.json"), JSON.stringify({
    paths: {
      [path]: { post: { operationId: "create", requestBody } },
      [assistantPath]: { post: { operationId: "chat", requestBody } },
      [ticketPath]: { post: { operationId: "post_admin_admin-assistant_ticket", requestBody } },
    },
  }));

  let requests = 0;
  let streamEvents = '{"type":"text","text":"Progress"}\n\n{"type":"done","output":"ok"}\n';
  const ticketPayload = { data: { ticket: "abt-fixture", expiresAt: new Date(Date.now() + 30_000).toISOString() }, error: null };
  const validTicketResponse = { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(ticketPayload) };
  let ticketReply: { status: number; headers: Record<string, string>; body?: string } = validTicketResponse;
  const server = createServer((request, response) => {
    requests++;
    if (request.url === ticketPath) {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        assert.equal(request.headers.authorization, "Bearer agt-fixture");
        assert.equal(request.headers.origin, undefined);
        assert.equal(request.headers.cookie, undefined);
        assert.deepEqual(JSON.parse(body), { challenge });
        response.writeHead(ticketReply.status, ticketReply.headers).end(ticketReply.body);
      });
      return;
    }
    request.resume();
    if (request.url === assistantPath && request.headers.accept === "application/x-ndjson") {
      response.writeHead(200, { "content-type": "application/x-ndjson" }).end(streamEvents);
      return;
    }
    response.writeHead(403, { "content-type": "application/json" }).end('{"error":{"code":"forbidden"}}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const { port } = server.address() as AddressInfo;
  await writeFile(join(directory, ".env.local"), `SITENERA_ORIGIN=http://127.0.0.1:${port}\nAGENT_TOKEN=agt-fixture\n`);

  async function call(output: string, input: string, operation = "create") {
    const child = spawn(process.execPath, [script, "call", "dev", operation, "-", output], { stdio: ["pipe", "pipe", "ignore"] });
    const body: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => body.push(chunk));
    child.stdin.end(input);
    const [exit] = await once(child, "close");
    return { exit, body: Buffer.concat(body).toString() };
  }

  const existing = join(directory, "existing.json");
  await writeFile(existing, "existing output");
  assert.equal((await call(existing, '{"body":{}}')).exit, 1);
  assert.equal(requests, 0);
  assert.equal(await readFile(existing, "utf8"), "existing output");

  const output = join(directory, "output.json");
  assert.equal((await call(output, '{"body":{"value":1e9999}}')).exit, 1);
  assert.equal(requests, 0);
  await assert.rejects(stat(output), { code: "ENOENT" });
  const forbidden = await call(output, '{"body":{}}');
  assert.equal(forbidden.exit, 1);
  assert.equal(requests, 1);
  assert.equal(JSON.parse(forbidden.body).error.code, "forbidden");
  await assert.rejects(stat(output), { code: "ENOENT" });
  const override = await call(output, '{"headers":{"Accept":"application/x-ndjson","Authorization":"Bearer agt-other"}}', "chat");
  assert.equal(override.exit, 1);
  assert.equal(requests, 1);
  const invalidTimeout = await call(output, '{"timeoutMs":0,"headers":{"Accept":"application/x-ndjson"}}', "chat");
  assert.equal(invalidTimeout.exit, 1);
  assert.equal(requests, 1);
  const streamInput = '{"timeoutMs":90000,"headers":{"Accept":"application/x-ndjson"},"body":{"messages":[{"role":"user","content":"Hello"}]}}';
  const streamed = await call(output, streamInput, "chat");
  assert.equal(streamed.exit, 0);
  assert.equal(requests, 2);
  assert.equal(await readFile(output, "utf8"), streamEvents);

  for (const [scenario, events] of [
    ["failed", '{"type":"error","message":"Fixture error"}\n'],
    ["incomplete", '{"type":"done","output":"Partial","incomplete":true}\n'],
    ["no-terminal", '{"type":"text","text":"Progress only"}\n'],
  ]) {
    streamEvents = events;
    const transcript = join(directory, scenario + ".ndjson");
    const result = await call(transcript, streamInput, "chat");
    assert.equal(result.exit, 1, scenario);
    assert.equal(await readFile(transcript, "utf8"), events);
  }

  async function exchangeTicket() {
    const child = spawn(process.execPath, [script, "ticket", "dev", "-"], { stdio: ["pipe", "pipe", "ignore"] });
    const body: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => body.push(chunk));
    child.stdin.end(JSON.stringify({ body: { challenge } }));
    const [exit] = await once(child, "close");
    return { exit, body: Buffer.concat(body).toString() };
  }

  const rejectedTicketResponses: typeof ticketReply[] = [
    { status: 200, headers: { "content-type": "text/html" }, body: "<html>Login</html>" },
    { status: 204, headers: {} },
    { ...validTicketResponse, body: "invalid JSON" },
    { ...validTicketResponse, body: JSON.stringify({ data: { expiresAt: ticketPayload.data.expiresAt } }) },
    { ...validTicketResponse, body: JSON.stringify({ data: { ticket: "abt-fixture", expiresAt: "2000-01-01T00:00:00.000Z" } }) },
  ];
  for (const reply of rejectedTicketResponses) {
    ticketReply = reply;
    assert.deepEqual(await exchangeTicket(), { exit: 1, body: "" });
  }
  ticketReply = { status: 302, headers: { location: "/login" } };
  const redirected = await exchangeTicket();
  assert.equal(redirected.exit, 1);
  assert.equal(JSON.parse(redirected.body).location, "/login");
  ticketReply = { ...validTicketResponse, status: 403, body: '{"error":{"code":"assistant_challenge_invalid"}}' };
  const denied = await exchangeTicket();
  assert.equal(denied.exit, 1);
  assert.equal(JSON.parse(denied.body).error.code, "assistant_challenge_invalid");
  ticketReply = validTicketResponse;
  const issued = await exchangeTicket();
  assert.equal(issued.exit, 0);
  assert.deepEqual(JSON.parse(issued.body), ticketPayload);
});
