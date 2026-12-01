import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAdminBrowserInvoker, createAdminMcpServer } from "../scripts/operation/admin-mcp.mjs";

test("MCP tool discovery and structured results share the existing scoped page action", async () => {
  const scope = crypto.randomUUID();
  const requests: unknown[] = [];
  const actions = { "form.1.inspect": { description: "Inspect form", inputSchema: { type: "object" } } };
  const server = createAdminMcpServer(async (args: Record<string, unknown>) => {
    requests.push(args);
    if (args.op === "read") return { status: "ok", scope, actions };
    return args.scope === scope
      ? { status: "ok", outcome: "applied_to_draft", output: { requestedFields: ["title"] } }
      : { status: "page_changed", output: { reason: "action_scope_changed" } };
  });
  const client = new Client({ name: "test-admin", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name), ["admin_page_inspect", "admin_page_call"]);
    assert.equal(tools[0]?.annotations?.readOnlyHint, true);
    assert.equal(tools[1]?.outputSchema?.type, "object");
    assert.deepEqual((await client.callTool({ name: "admin_page_inspect", arguments: {} })).structuredContent, {
      status: "ok", scope, actions,
    });
    const args = { scope, action: "form.1.setValues", args: { values: { title: "New title" } } };
    const result = await client.callTool({ name: "admin_page_call", arguments: args });
    assert.partialDeepStrictEqual(result.structuredContent, { outcome: "applied_to_draft" });
    const longArgs = { scope, action: "form.1.setControlValue", args: {
      path: ["description"], value: "a".repeat(12_000), draftRevision: "current",
    } };
    assert.partialDeepStrictEqual((await client.callTool({ name: "admin_page_call", arguments: longArgs })).structuredContent, { status: "ok" });
    assert.equal((await client.callTool({
      name: "admin_page_call", arguments: { ...longArgs, action: "picker.edit.search" },
    })).isError, true);
    const stale = await client.callTool({ name: "admin_page_call", arguments: { ...args, scope: crypto.randomUUID() } });
    assert.equal(stale.isError, true);
    assert.partialDeepStrictEqual(stale.structuredContent, { status: "page_changed" });
    assert.deepEqual(requests.slice(0, 2), [{ op: "read" }, { op: "execute", ...args }]);
  } finally {
    await client.close();
    await server.close();
  }
});

test("the Admin MCP debug connection requires a local endpoint and rejects insecure remote origins", () => {
  const env = { SITENERA_ADMIN_TAB_URL: "https://admin.example.test/editor", SITENERA_ORIGIN: "https://example.test", AGENT_TOKEN: "agt-test" };
  assert.throws(() => createAdminBrowserInvoker({ ...env, SITENERA_ADMIN_DEBUGGER_URL: "https://example.test:9222" }), /loopback/);
  assert.throws(() => createAdminBrowserInvoker({ ...env, SITENERA_ORIGIN: "http://example.test" }), /HTTPS/);
});

test("MCP rediscovers a closed tab by exact URL and never sends its old scope to the replacement", async (t) => {
  const tabUrl = "http://127.0.0.1:3001/editor";
  const debuggerUrl = "http://127.0.0.1:9222";
  const scopeById = new Map([["original", crypto.randomUUID()], ["replacement", crypto.randomUUID()]]);
  const challenge = crypto.randomUUID();
  const ticket = "abt-test";
  const invocations: string[] = [];
  let ids = ["original"];
  let address = tabUrl;
  let tickets = 0;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname === "/json/list") {
      return Response.json(ids.map((id) => ({
        id, type: "page", url: address, webSocketDebuggerUrl: `ws://127.0.0.1:9222/devtools/page/${id}`,
      })));
    }
    tickets++;
    return Response.json({ data: { ticket } });
  });
  class DebuggerSocket extends EventTarget {
    private id: string;
    constructor(url: URL) {
      super();
      this.id = url.pathname.split("/").at(-1)!;
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(message: string) {
      const { id, params } = JSON.parse(message);
      const request = params.expression.includes('"op":"execute"') ? "execute" : "read";
      const value = id === 1 ? { challenge } : { status: "ok", scope: scopeById.get(this.id) };
      if (id === 2) invocations.push(`${this.id}:${request}`);
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result: { result: { value } } }) })));
    }
    close() {}
  }
  const originalSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")!;
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: DebuggerSocket });
  t.after(() => Object.defineProperty(globalThis, "WebSocket", originalSocket));
  const invoke = createAdminBrowserInvoker({
    SITENERA_ADMIN_TAB_URL: tabUrl, SITENERA_ADMIN_DEBUGGER_URL: debuggerUrl,
    SITENERA_ORIGIN: "http://127.0.0.1:3000", AGENT_TOKEN: "agt-test",
  });
  const signal = new AbortController().signal;
  const call = (scope: string) => invoke({ op: "execute", scope, action: "form.1.setValues", args: {} }, signal);
  assert.deepEqual(await call(scopeById.get("original")!), { status: "page_changed", output: { reason: "action_scope_changed" } });
  assert.equal(tickets, 0);
  const oldScope = (await invoke({ op: "read" }, signal)).scope;
  assert.equal(oldScope, scopeById.get("original"));
  assert.ok(oldScope);
  ids = ["replacement"];
  assert.deepEqual(await call(oldScope), { status: "page_changed", output: { reason: "browser_tab_changed" } });
  assert.equal(tickets, 1);
  ids = ["replacement", "duplicate"];
  await assert.rejects(invoke({ op: "read" }, signal), /matching SITENERA_ADMIN_TAB_URL/);
  ids = ["replacement"];
  const scope = (await invoke({ op: "read" }, signal)).scope;
  assert.equal(scope, scopeById.get("replacement"));
  assert.ok(scope);
  assert.deepEqual(await call(oldScope), { status: "page_changed", output: { reason: "action_scope_changed" } });
  assert.equal((await call(scope)).status, "ok");
  address = "http://127.0.0.1:9999/elsewhere";
  assert.deepEqual(await call(scope), { status: "page_changed", output: { reason: "browser_origin_changed" } });
  assert.deepEqual(invocations, ["original:read", "replacement:read", "replacement:execute"]);
  assert.equal(tickets, 3);
});
