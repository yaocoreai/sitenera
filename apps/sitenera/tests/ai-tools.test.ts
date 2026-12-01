import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { appAI } from "@service/app/ai.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { commonAIToolKeys } from "@service/common/ai/tools/index.ts";
import { chatAIToolKeys } from "@service/features/chat/ai.ts";
import { cmsAIToolKeys } from "@service/features/cms/ai/index.ts";
import { AIError, AINotConfiguredError, createAIService } from "@service/common/ai/index.ts";
import { describeAI } from "@service/common/ai/catalog.ts";
import { readClock } from "@service/common/ai/tools/clock.ts";
import { probeAIProvider } from "@service/common/ai/probe.ts";
import { performNetRequest } from "@service/common/ai/tools/request.ts";
import { chatWithAdminAssistant } from "@service/common/ai/admin.ts";
import type { AIRunInput, AIRunResult } from "@service/common/ai/contracts.ts";
import { parseRequestPart, type RequestContext } from "@service/common/route/controller.ts";
import type { ConfigRecord } from "@service/common/config/contracts.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { adminAssistantAgent } from "@service/features/admin/assistant/agent.ts";
import { adminAssistantChatToolKeys, adminAssistantToolKeys, adminAssistantTools } from "@service/features/admin/assistant/tools.ts";
import { issueAssistantGuideTicket, prepareAdminAssistantReference, readAdminAssistantGuideOrigin, verifyAssistantGuideTicket } from "@service/features/admin/assistant/guides.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import { createAuthService } from "@service/common/auth/service.ts";
import { adminRealm } from "@service/features/admin/realm.ts";
import { issueAgentToken } from "@service/features/admin/agent/service.ts";
import { adminAssistantToolCallTable, adminTables } from "@service/features/admin/tables.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { createAgentDocumentHandler } from "../../admin/src/features/admin/agent/route.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { configTables } from "@service/common/config/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { createAdminAssistantBrowserToolReader, submitAdminAssistantBrowserTool } from "@service/features/admin/assistant/browser-tools.ts";
import { readAssistantBrowserTool } from "../../admin/src/features/admin/assistant/browser-tool-result.ts";
import type { AssistantBrowserToolRequest } from "../../admin/src/api/modules/ai.ts";

const failRequest: RequestContext["fail"] = (status, code, message, details) => {
  throw new ServiceFailure({ status, code, message, details });
};
const parseRequest: RequestContext["parse"] = (schema, value, part) =>
  parseRequestPart(schema, value, part, failRequest);

const config = {
  async get() {
    return undefined;
  },
  async set() {
    throw new Error("unused");
  },
  async delete() {
    return false;
  },
};

test("Admin assistant streams a conversation with a scoped page and selection snapshot", async () => {
  const received: AIRunInput[] = [];
  let finishReason: AIRunResult["finishReason"] = "stop";
  const messages = [
    { role: "user", content: "How do feeds work?" },
    { role: "assistant", content: "They use a Merchant template." },
    { role: "user", content: "Where am I now?" },
  ];
  const page = { pageId: "cms-modules-entries", feature: "cms.entries", guideSlug: "cms-entries", moduleId: "products" };
  const selection = { entryIds: ["entry-1"], selectedCount: 1, editingEntryId: "entry-2" };
  const pageContext = { operation: { kind: "edit", targetId: "entry-2" } };
  const context = {
    body: { messages, page, selection, pageContext },
    state: { auth: { audience: "admin", accountId: "admin-1", user: {} } },
    headers: new Headers({ accept: "application/x-ndjson" }),
    signal: new AbortController().signal,
    app: {
      async ai() {
        return {
          async run(input: AIRunInput) {
            received.push(input);
            input.onProgress?.({ type: "text", text: "Merchant" });
            return { text: "Merchant", finishReason };
          },
        };
      },
    },
    fail: failRequest,
    parse: parseRequest,
    stream(body, type) { return new Response(body, { headers: { "content-type": type } }); },
    json(body: unknown) { return Response.json(body); },
  } satisfies Pick<RequestContext, "fail" | "parse"> & {
    stream(body: ReadableStream<Uint8Array>, type: string): Response;
    [key: string]: unknown;
  };
  const request = context as unknown as RequestContext;
  const response = await chatWithAdminAssistant(request, adminAssistantAgent, adminAssistantChatToolKeys) as unknown as Response;
  assert.match(response.headers.get("content-type") ?? "", /^application\/x-ndjson/);
  assert.deepEqual((await response.text()).trim().split("\n").map((line) => JSON.parse(line)), [
    { type: "text", text: "Merchant" },
    { type: "done", output: "Merchant" },
  ]);
  assert.equal(received[0]?.agent, "admin.assistant");
  assert.doesNotMatch(received[0]?.instructions ?? "", /\p{Script=Han}/u);
  assert.match(received[0]?.instructions ?? "", /snapshot from question time/);
  assert.doesNotMatch(received[0]?.instructions ?? "", /discover live state/);
  assert.deepEqual(received[0]?.tools, adminAssistantChatToolKeys);
  assert.deepEqual(received[0]?.requiredTools, adminAssistantChatToolKeys);
  assert.deepEqual(received[0]?.context, { page, selection, pageContext });
  assert.deepEqual(received[0]?.messages?.slice(0, -1), messages.slice(0, -1));
  assert.deepEqual(JSON.parse(received[0]?.messages?.at(-1)?.content ?? ""), { question: messages.at(-1)?.content, page, selection, pageContext });

  const { tools } = await adminAssistantTools.load();
  const readPage = await tools.find((tool) => tool.key === adminAssistantToolKeys[0])!.create({});
  const readSelection = await tools.find((tool) => tool.key === adminAssistantToolKeys[1])!.create({});
  const readContext = await tools.find((tool) => tool.key === "admin.assistant.context")!.create({});
  assert.deepEqual(await readContext({ op: "read" }, { agent: adminAssistantAgent, context: received[0]?.context }), {
    status: "ok", source: "snapshot", page, context: pageContext, actions: {},
  });
  assert.deepEqual(await readPage({}, { agent: adminAssistantAgent, context: received[0]?.context }), { source: "snapshot", page });
  assert.deepEqual(await readSelection({}, { agent: adminAssistantAgent, context: received[0]?.context }), { source: "snapshot", selection });
  assert.deepEqual(await readSelection({}, { agent: adminAssistantAgent, context: { page } }), { status: "unavailable" });
  assert.deepEqual(await readSelection({}, { agent: "chat.support", context: received[0]?.context }), { status: "unavailable" });

  await assert.rejects(() => chatWithAdminAssistant({ ...request, state: {} } as RequestContext, adminAssistantAgent, adminAssistantToolKeys), {
    status: 401,
  });
  await assert.rejects(() => chatWithAdminAssistant({
    ...request, body: { messages: [messages[1]] },
  }, adminAssistantAgent, adminAssistantToolKeys), { status: 400, code: "ai_invalid" });
  await assert.rejects(() => chatWithAdminAssistant({
    ...request, body: { messages, page: { ...page, pageId: "dashboard" }, selection },
  }, adminAssistantAgent, adminAssistantToolKeys), { status: 400, code: "ai_invalid" });
  assert.equal(received.length, 1);

  const retry = {
    pageActions: [{ action: "openEditor", interfaceOnly: true, browserStatus: "finished", serviceStatus: "unavailable" }, { action: "save" }],
  };
  const retried = await chatWithAdminAssistant({
    ...request, body: { messages, page, retry, liveBrowserTools: true },
  }, adminAssistantAgent, adminAssistantChatToolKeys, undefined, () => async () => ({ status: "unavailable" })) as unknown as Response;
  await retried.text();
  assert.deepEqual(JSON.parse(received[1]?.messages?.at(-1)?.content ?? "").retry, retry);
  assert.match(received[1]?.instructions ?? "", /read-only retry/);
  assert.match(received[1]?.instructions ?? "", /Missing status means/);
  assert.match(received[1]?.instructions ?? "", /interfaceOnly value of true identifies an action on page controls/);
  assert.doesNotMatch(received[1]?.instructions ?? "", /Execute actions that change the page or its data only when the user asks/);
  await assert.rejects(() => chatWithAdminAssistant({
    ...request, body: { messages, page, retry: { pageActions: Array.from({ length: 17 }, () => ({ action: "openEditor" })) } },
  }, adminAssistantAgent, adminAssistantChatToolKeys), { status: 400 });

  finishReason = "length";
  const incomplete = await chatWithAdminAssistant(request, adminAssistantAgent, adminAssistantChatToolKeys) as unknown as Response;
  assert.deepEqual((await incomplete.text()).trim().split("\n").map((line) => JSON.parse(line)), [
    { type: "text", text: "Merchant" },
    { type: "done", output: "Merchant", incomplete: true },
  ]);
  const jsonReply = await chatWithAdminAssistant({
    ...request, headers: new Headers({ accept: "application/json" }),
  }, adminAssistantAgent, adminAssistantChatToolKeys) as unknown as Response;
  assert.deepEqual(await jsonReply.json(), { output: "Merchant", incomplete: true });
  for (const reason of ["content-filter", "error", "other"] as const) {
    finishReason = reason;
    const failed = await chatWithAdminAssistant(request, adminAssistantAgent, adminAssistantChatToolKeys) as unknown as Response;
    assert.deepEqual((await failed.text()).trim().split("\n").map((line) => JSON.parse(line)).at(-1), {
      type: "error", message: "The assistant did not return a complete reply.",
    });
  }
});

test("Admin assistant executes registered file lookups through the authenticated Service routes", async (testContext) => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  testContext.after(() => database.close());
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...adminTables]));
  const site = await createCmsSiteService(database).create({
    defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd", domains: [],
  });
  const file = await createCmsSiteFileService(database).create(site.id, {
    path: "/llms.txt", contentType: "text/plain", content: { type: "text", text: "Fixture site file" },
  });
  database.execute(`insert into admin_accounts (id, account, name, password_hash, status, created_at, updated_at)
    values ('operator', 'operator', 'Operator', 'unused', 'active', '2026-01-01', '2026-01-01'),
      ('other', 'other', 'Other', 'unused', 'active', '2026-01-01', '2026-01-01')`);
  const cached = new Map<string, string>();
  let preserveAgentCache = false;
  const cache: Cache = {
    async get(key) { return cached.get(key) ?? null; },
    async getMany(keys) { return keys.map((key) => cached.get(key) ?? null); },
    async put(key, value) { cached.set(key, value); },
    async delete(key) {
      if (!preserveAgentCache || !key.startsWith("admin.agent.token.")) cached.delete(key);
    },
    async list() { return [...cached.keys()]; },
  };
  const auth = createAuthService({
    crypto: createCryptoService({ appKey: "fixture-key-for-assistant-sessions" }),
    cache,
  });
  const client = { deviceId: "browser", clientType: "web", deviceName: null, ipAddress: null, userAgent: null };
  const original = await openSession(auth, adminRealm, database, { accountId: "operator", token: "rt-original", client });
  const fallback = await openSession(auth, adminRealm, database, {
    accountId: "operator", token: "rt-fallback", client: { ...client, deviceId: "other-browser" },
  });
  assert.notEqual(original.sessionId, fallback.sessionId);
  const access = await issueAccess(auth, adminRealm, database, original.sessionId);
  assert.ok(access);
  const secondTabSession = await openSession(auth, adminRealm, database, {
    accountId: "operator", token: "rt-second-tab", client: { ...client, deviceId: "second-tab-device" },
  });
  const secondAccess = await issueAccess(auth, adminRealm, database, secondTabSession.sessionId);
  assert.ok(secondAccess);
  const guideCrypto = createCryptoService({ appKey: "fixture-key-for-browser-bridge-only" });
  const fixturePassword = "fixture-admin-password";
  await database.prepare("update admin_accounts set password_hash = ? where id = 'operator'")
    .bind(await guideCrypto.hashPassword(fixturePassword)).run();
  let passwordCheckAllowed = true;
  const guideServer = createServer((request, response) => {
    if (request.url !== "/llms/assistant/cms-files.txt" || !request.headers.authorization?.startsWith("Bearer adg-")) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" }).end("CMS files fixture");
  });
  await new Promise<void>((resolve) => guideServer.listen(0, "127.0.0.1", resolve));
  testContext.after(() => new Promise<void>((resolve, reject) =>
    guideServer.close((error) => error ? reject(error) : resolve())));
  const guideOrigin = `http://127.0.0.1:${(guideServer.address() as AddressInfo).port}`;
  const otherOrigin = "https://admin-other.example";
  let databaseUnavailable = false;
  let authChecks = 0;
  let afterAccessRevocation: unknown;
  let bridgeCatalog: unknown;
  const app = {
    platform: { mode: "development", appName: "sitenera", environment: { SERVICE_ORIGINS: `https://service.example,${guideOrigin},${otherOrigin}` } },
    configuration: { allowedOrigins: [guideOrigin, otherOrigin] },
    crypto: async () => guideCrypto,
    coordination: async () => ({ claim: async () => passwordCheckAllowed }),
    cache: async () => cache,
    config: async () => config,
    database: async () => {
      if (databaseUnavailable) throw new ServiceFailure({
        status: 503, code: "database_unavailable", message: "Database temporarily unavailable",
      });
      return database;
    },
    auth: async () => ({
      ...auth,
      async readAccess(audience: string, token: string) {
        authChecks++;
        assert.equal(audience, "admin");
        return auth.readAccess(audience, token);
      },
    }),
    ai: async () => ai,
  };
  const ai = createAIService({
    app,
    registry: appAI,
    getConfig: async () => ({
      ...config,
      async get(key) {
        if (key === "ai.provider.default") return {
          key, encoding: "json-row", visibility: "private", version: 1, updatedAt: "2026-01-01T00:00:00.000Z",
          value: { apiKey: "fixture-provider-key" },
        };
      },
    }),
    providers: {
      create: () => ({
        async generateText(input) {
          assert.match(input.system, /admin_assistant_api_describe/);
          assert.deepEqual(input.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), bridgeCatalog);
          const describe = input.tools.find(({ name }) => name === "admin_assistant_api_describe")!;
          const call = input.tools.find(({ name }) => name === "admin_assistant_api_call")!;
          const listId = "get_admin_cms-file_list";
          const resolveId = "post_admin_cms-file_resolve";
          const catalog = await describe.execute({ slug: "cms-files" }, {}) as {
            status: string;
            operations: { id: string; body?: { required: string[] } }[];
          };
          assert.equal(catalog.status, "ok");
          assert.deepEqual(catalog.operations.map(({ id }) => id), [listId, resolveId]);
          assert.deepEqual(catalog.operations[1]?.body?.required, ["ids"]);
          assert.deepEqual(await describe.execute({ slug: "storage" }, {}), { status: "ok", operations: [] });
          assert.deepEqual(await call.execute({ operationId: "patch_admin_cms-file_update" }, {}), {
            status: "invalid_args", code: "operation_not_registered",
          });
          assert.equal(authChecks, 1);
          assert.deepEqual(await call.execute({ operationId: listId, query: { siteId: site.id } }, {}), {
            status: "ok", httpStatus: 200, data: [file],
          });
          assert.deepEqual(await call.execute({ operationId: resolveId, body: { ids: [file.id] } }, {}), {
            status: "ok", httpStatus: 200, data: [file],
          });
          const invalid = await call.execute({ operationId: resolveId, body: { ids: ["not-a-uuid"] } }, {}) as {
            code: string; details: { part: string; issues: { path: string }[] };
          };
          assert.equal(invalid.code, "invalid_input");
          assert.equal(invalid.details.part, "body");
          assert.equal(invalid.details.issues[0]?.path, "ids.0");
          assert.equal(authChecks, 4);
          const longFile = await createCmsSiteFileService(database).create(site.id, {
            path: "/long.txt", contentType: "text/plain", content: { type: "text", text: '\u957f\u6587\u672c😀"\n'.repeat(8_000) },
          });
          const lookup = { operationId: resolveId, body: { ids: [longFile.id] } };
          type Chunk = { status: string; jsonChunk: string; responseRevision: string; nextResponseOffset: number | null };
          const first = await call.execute(lookup, {}) as Chunk;
          assert.equal(first.status, "partial");
          assert.notEqual(first.nextResponseOffset, null);
          let data = first.jsonChunk;
          let next = first.nextResponseOffset;
          while (next !== null) {
            const part = await call.execute({ ...lookup, responseOffset: next, responseRevision: first.responseRevision }, {}) as Chunk;
            assert.equal(part.status, "partial");
            assert.ok(JSON.stringify(part).length <= 32_768);
            assert.ok(part.nextResponseOffset === null || part.nextResponseOffset > next);
            data += part.jsonChunk;
            next = part.nextResponseOffset;
          }
          assert.deepEqual(JSON.parse(data), [longFile]);
          await createCmsSiteFileService(database).update(longFile.id, {
            expectedRevision: longFile.revision, content: { type: "text", text: "Changed" },
          });
          assert.deepEqual(await call.execute({
            ...lookup, responseOffset: first.nextResponseOffset, responseRevision: first.responseRevision,
          }, {}), { status: "unavailable", code: "api_response_changed" });
          databaseUnavailable = true;
          const failure = await call.execute({ operationId: listId }, {}) as {
            status: string; httpStatus: number; code: string; message: string; requestId: string;
          };
          assert.equal(failure.status, "failed");
          assert.equal(failure.httpStatus, 503);
          assert.equal(failure.code, "database_unavailable");
          assert.equal(failure.message, "Database temporarily unavailable");
          assert.ok(failure.requestId);
          databaseUnavailable = false;
          const previousAuthChecks = authChecks;
          await auth.forgetAccess("admin", [access.accessHash]);
          afterAccessRevocation = await call.execute({ operationId: listId }, {});
          assert.equal(authChecks, previousAuthChecks + 1);
          return { text: "Read the site file.", model: "fixture", finishReason: "stop", usage: {} };
        },
      }),
    },
  });
  const runtime = await openServiceRuntime(defineServiceApplication({
    modules: appRouteModules, middleware: appMiddlewares, scopes: appScopeMiddlewares,
  }), app as unknown as RequestContext["app"]);
  const gateway = createServiceGateway(runtime);
  const application = app as unknown as RequestContext["app"];
  const { token, credential } = await issueAgentToken(application, original, "bridge fixture");
  const other = await openSession(auth, adminRealm, database, { accountId: "other", token: "rt-other", client });
  const { token: otherToken } = await issueAgentToken(application, other, "other account fixture");
  const agentHeaders = { authorization: `Bearer ${token}` };
  const browserHeaders = { origin: guideOrigin, cookie: `sitenera_admin_access=${access.accessToken}` };
  const pageInstance = crypto.randomUUID();
  async function post(path: string, input: object, credentials: Record<string, string> = browserHeaders) {
    const response = await gateway(new Request(`https://service.example/_/admin/admin-assistant/${path}`, {
      method: "POST",
      headers: { ...credentials, "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
    return { status: response.status, body: await response.json() };
  }
  function accepted(response: Awaited<ReturnType<typeof post>>) {
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
  }
  function denied(response: Awaited<ReturnType<typeof post>>, code: string, status = 403) {
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body.error.code, code);
  }
  async function challenge(request: object): Promise<string> {
    return accepted(await post("challenge", { pageInstance, request })).challenge;
  }
  async function grant(request: object) {
    const id = await challenge(request);
    return { id, ...accepted(await post("ticket", { challenge: id }, agentHeaders)) } as {
      id: string; ticket: string; expiresAt: string;
    };
  }
  async function bridge(request: object) {
    const { ticket } = await grant(request);
    return accepted(await post("tool", { pageInstance, request, ticket }));
  }
  const listRequest = { op: "list" };
  const callRequest = { op: "call", name: "admin_assistant_api_describe", args: { slug: "cms-files" } };
  denied(await post("verify-password", { currentPassword: fixturePassword }, agentHeaders), "auth_session_invalid", 401);
  denied(await post("verify-password", { currentPassword: "incorrect" }), "admin_current_password_invalid");
  passwordCheckAllowed = false;
  denied(await post("verify-password", { currentPassword: fixturePassword }), "admin_password_check_rate_limited", 429);
  passwordCheckAllowed = true;
  assert.deepEqual(accepted(await post("verify-password", { currentPassword: fixturePassword })), { verified: true });
  denied(await post("challenge", { pageInstance, request: { ...callRequest, op: "bogus" } }), "invalid_input", 400);
  denied(await post("challenge", { pageInstance, request: { ...listRequest, args: {} } }), "invalid_input", 400);
  denied(await post("tool", { pageInstance, request: listRequest }), "assistant_ticket_required");
  denied(await post("tool", { pageInstance, request: callRequest }), "assistant_ticket_required");
  denied(await post("challenge", { pageInstance, request: listRequest }, agentHeaders), "auth_session_invalid", 401);
  const challengeId = await challenge(listRequest);
  denied(await post("ticket", { challenge: challengeId }), "assistant_agent_key_required");
  denied(await post("ticket", { challenge: challengeId }, { authorization: `Bearer ${otherToken}` }), "assistant_challenge_invalid");
  denied(await post("ticket", { challenge: challengeId }, { authorization: "Bearer agt-invalid" }), "auth_session_invalid", 401);
  const issued = await Promise.all([
    post("ticket", { challenge: challengeId }, agentHeaders),
    post("ticket", { challenge: challengeId }, agentHeaders),
  ]);
  assert.deepEqual(issued.map(({ status }) => status).sort(), [200, 403]);
  const listTicket = accepted(issued.find(({ status }) => status === 200)!).ticket;
  const listInput = { pageInstance, request: listRequest, ticket: listTicket };
  denied(await post("tool", listInput, agentHeaders), "auth_session_invalid", 401);
  const consumed = await Promise.all([post("tool", listInput), post("tool", listInput)]);
  assert.deepEqual(consumed.map(({ status }) => status).sort(), [200, 403]);
  denied(await post("tool", listInput), "assistant_ticket_invalid");
  const { ticket } = await grant(callRequest);
  const callInput = { pageInstance, request: callRequest, ticket };
  denied(await post("tool", { ...callInput, pageInstance: crypto.randomUUID() }), "assistant_ticket_invalid");
  denied(await post("tool", callInput, { ...browserHeaders, origin: otherOrigin }), "assistant_ticket_invalid");
  denied(await post("tool", callInput, { ...browserHeaders, cookie: `sitenera_admin_access=${secondAccess.accessToken}` }), "assistant_ticket_invalid");
  denied(await post("tool", { ...callInput, request: { ...callRequest, args: { slug: "storage" } } }), "assistant_ticket_invalid");
  denied(await post("tool", { ...callInput, request: { ...callRequest, name: "admin_assistant_guide" } }), "assistant_ticket_invalid");
  denied(await post("tool", { ...callInput, request: { ...callRequest, guideSlug: "cms-files" } }), "assistant_ticket_invalid");
  assert.equal(accepted(await post("tool", callInput)).result.status, "ok");
  const orderedCall = {
    op: "call", name: "admin_assistant_context",
    args: { op: "execute", scope: crypto.randomUUID(), action: "form.edit.setValues", args: { values: { title: "New title", summary: "New summary" } } },
  };
  const orderedTicket = (await grant(orderedCall)).ticket;
  const reorderedCall = {
    ...orderedCall,
    args: { ...orderedCall.args, args: { values: { summary: "New summary", title: "New title" } } },
  };
  denied(await post("tool", { pageInstance, request: reorderedCall, ticket: orderedTicket }), "assistant_ticket_invalid");
  assert.equal(accepted(await post("tool", { pageInstance, request: orderedCall, ticket: orderedTicket })).kind, "browser");
  const longDraftArgs = {
    ...orderedCall.args,
    action: "form.edit.setControlValue",
    args: { path: ["description"], draftRevision: "current", value: "<p>" + "a".repeat(12_000) + "</p>" },
  };
  assert.deepEqual(await bridge({ ...orderedCall, args: longDraftArgs }), { kind: "browser", request: longDraftArgs });
  assert.deepEqual(await bridge({ ...orderedCall, args: {
    ...longDraftArgs, action: "picker.edit.search", args: { keyword: "a".repeat(8_500) },
  } }), { kind: "result", result: { status: "invalid_args", reason: "action_args_too_large", maximum: 8_192 } });
  denied(await post("challenge", { pageInstance, request: { ...orderedCall, args: {
    ...longDraftArgs, args: { value: "a".repeat(35_000) },
  } } }), "invalid_input", 400);
  const expired = await grant(callRequest);
  assert.ok(Date.parse(expired.expiresAt) <= Date.now() + 30_000);
  database.execute(`update admin_assistant_bridge_tickets set expires_at = '2000-01-01' where id = '${expired.id}'`);
  denied(await post("tool", { ...callInput, ticket: expired.ticket }), "assistant_ticket_invalid");
  denied(await post("ticket", { challenge: expired.id }, agentHeaders), "assistant_challenge_invalid");
  bridgeCatalog = (await bridge({ op: "list" })).tools;
  assert.deepEqual(await bridge({
    op: "call", name: "admin_assistant_context", args: { op: "read" },
  }), { kind: "browser", request: { op: "read" } });
  assert.deepEqual(await bridge({
    op: "call", name: "admin_assistant_context", args: { op: "execute", action: "missing" },
  }), { kind: "result", result: { status: "invalid_args" } });
  assert.deepEqual(await bridge({
    op: "call", name: "admin_assistant_api_call", args: { operationId: "get_admin_cms-file_list" },
  }), { kind: "result", result: { status: "ok", httpStatus: 200, data: [file] } });
  assert.deepEqual(await bridge({
    op: "call", name: "admin_assistant_guide", args: {}, guideSlug: "cms-files",
  }), { kind: "result", result: { status: "available", slug: "cms-files", text: "CMS files fixture", truncated: false, source: "snapshot" } });
  const revokedGrant = await grant(listRequest);
  const survivingKey = await issueAgentToken(application, original, "another bridge credential");
  const survivingChallenge = await challenge(listRequest);
  const survivingGrant = accepted(await post("ticket", { challenge: survivingChallenge }, {
    authorization: `Bearer ${survivingKey.token}`,
  }));
  preserveAgentCache = true;
  await runtime.call("DELETE admin.admin-agent.delete", {
    headers: browserHeaders, body: { id: credential.id },
  });
  denied(await post("tool", { ...listInput, ticket: revokedGrant.ticket }), "assistant_ticket_invalid");
  denied(await post("ticket", { challenge: await challenge(listRequest) }, agentHeaders), "auth_session_invalid", 401);
  assert.deepEqual(accepted(await post("tool", { ...listInput, ticket: survivingGrant.ticket })).tools, bridgeCatalog);
  authChecks = 0;
  const response = await gateway(new Request("https://service.example/_/admin/ai/assistant-chat", {
    method: "POST",
    headers: {
      cookie: `sitenera_admin_access=${access.accessToken}; sitenera_admin_refresh=rt-fallback`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "Read my site files." }] }),
  }));
  const reply = await response.json();
  assert.equal(response.status, 200, JSON.stringify(reply));
  assert.deepEqual(reply.data, { output: "Read the site file." });
  const rejected = afterAccessRevocation as { httpStatus: number; code: string };
  assert.equal(rejected.httpStatus, 401);
  assert.equal(rejected.code, "auth_session_changed");
  assert.equal(await adminRealm.accessHash(database, fallback.sessionId) !== null, false,
    "Rejecting a different session must not issue access for it");
  await assert.rejects(runtime.call("GET admin.cms-file.list", {
    headers: { cookie: `sitenera_admin_access=${access.accessToken}` },
    expectedPrincipal: original,
  }), { status: 401, code: "auth_session_invalid" });
  const refreshed = await runtime.call("GET admin.cms-file.list", {
    headers: { cookie: `sitenera_admin_access=${access.accessToken}; sitenera_admin_refresh=rt-original` },
    expectedPrincipal: original,
  });
  assert.equal(refreshed.result.status, 200);
});

test("Admin assistant resumes a live tool with the current browser selection", async (testContext) => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  testContext.after(() => database.close());
  database.execute(renderSqlSchema([adminAssistantToolCallTable]));
  const original = { pageId: "cms-modules-entries", feature: "cms.entries", guideSlug: "cms-entries", moduleId: "products" };
  const originalSelection = { entryIds: ["old"], selectedCount: 1 };
  const latestSelection = { entryIds: ["new"], selectedCount: 1 };
  const { tools } = await adminAssistantTools.load();
  const readSelection = await tools.find((tool) => tool.key === "admin.assistant.selection")!.create({});
  const received: unknown[] = [];
  const context = {
    body: { messages: [{ role: "user", content: "What is currently selected?" }], page: original, selection: originalSelection, liveBrowserTools: true },
    state: { auth: { audience: "admin", accountId: "admin-1", sessionId: "session-1", user: {} } },
    headers: new Headers({ accept: "application/x-ndjson" }),
    signal: new AbortController().signal,
    app: {
      async database() { return database; },
      async ai() {
        return {
          async run(input: AIRunInput) {
            assert.ok(input.readClientTool);
            assert.equal(input.minimumSteps, 6);
            assert.match(input.finalAnswerInstructions ?? "", /partial/);
            assert.match(input.instructions ?? "", /readOnly/);
            assert.match(input.instructions ?? "", /readDataset.*nextOffset/);
            received.push(await readSelection({}, {
              agent: adminAssistantAgent, context: input.context, readClientTool: input.readClientTool,
            }));
            return { text: "Tool completed.", finishReason: "stop" };
          },
        };
      },
    },
    fail: failRequest,
    parse: parseRequest,
    stream(body, type) { return new Response(body, { headers: { "content-type": type } }); },
    json(body: unknown) { return Response.json(body); },
  } satisfies Pick<RequestContext, "fail" | "parse"> & {
    stream(body: ReadableStream<Uint8Array>, type: string): Response;
    [key: string]: unknown;
  };
  const request = context as unknown as RequestContext;
  const response = await chatWithAdminAssistant(
    request, adminAssistantAgent, adminAssistantToolKeys, undefined, createAdminAssistantBrowserToolReader,
  ) as unknown as Response;
  const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const event = JSON.parse((await stream.read()).value!) as AssistantBrowserToolRequest;
  assert.equal(event.type, "client-tool");
  assert.equal(event.name, "selection");
  const location = { key: "products", page: original, signal: request.signal };
  const result = readAssistantBrowserTool(event, location, location, () => latestSelection);
  await assert.rejects(() => submitAdminAssistantBrowserTool({
    ...request, body: result, state: { ...request.state, auth: { ...request.state.auth!, sessionId: "session-2" } },
  }), { status: 404 });
  await assert.rejects(() => submitAdminAssistantBrowserTool({
    ...request, body: { ...result, selection: undefined },
  }), { status: 400, code: "assistant_tool_result_invalid" });
  const accepted = await submitAdminAssistantBrowserTool({ ...request, body: result }) as unknown as Response;
  assert.deepEqual(await accepted.json(), { accepted: true });
  await assert.rejects(() => submitAdminAssistantBrowserTool({ ...request, body: result }), { status: 404 });
  assert.deepEqual(JSON.parse((await stream.read()).value!), { type: "done", output: "Tool completed." });
  assert.equal((await stream.read()).done, true);
  assert.deepEqual(received, [{ status: "ok", page: original, selection: latestSelection }]);
  const otherModule = { ...location, key: "other-module", page: { ...original, moduleId: "different" } };
  assert.deepEqual(readAssistantBrowserTool(event, location, otherModule, () => {
    throw new Error("Selected rows from a different module must not be read");
  }), { callId: event.callId, kind: "selection", status: "page_changed", page: { ...original, moduleId: "different" } });

  assert.deepEqual(readAssistantBrowserTool(event, location, location, null), {
    callId: event.callId, kind: "selection", status: "unavailable",
  });
  const empty = { entryIds: [], selectedCount: 0 };
  assert.deepEqual(readAssistantBrowserTool(event, location, location, () => empty), {
    callId: event.callId, kind: "selection", status: "ok", page: original, selection: empty,
  });

  const readContext = await tools.find(({ key }) => key === "admin.assistant.context")!.create({});
  const scope = crypto.randomUUID();
  const browserCall = Promise.withResolvers<AssistantBrowserToolRequest>();
  const toolReader = createAdminAssistantBrowserToolReader(request, (progress) => {
    if (progress.type === "client-tool") browserCall.resolve(progress);
  }, new AbortController().signal);
  const args = { op: "execute", scope, action: "openEditor", args: { entryId: "new" } };
  assert.deepEqual(await readContext(args, { agent: adminAssistantAgent }), { status: "unavailable" });
  const execution = readContext(args, { agent: adminAssistantAgent, readClientTool: (kind, payload) => toolReader(kind, payload, "model-call") });
  const actionEvent = await browserCall.promise;
  assert.equal(actionEvent.name, "context");
  assert.equal(actionEvent.toolCallId, "model-call");
  assert.deepEqual(actionEvent.request, args);
  assert.ok(actionEvent.expiresAt! > Date.now());
  const outcome = { callId: actionEvent.callId, kind: "context", status: "ok", page: original, output: { panel: "entry-editor", entryId: "new" } };
  await assert.rejects(() => submitAdminAssistantBrowserTool({
    ...request, body: outcome, state: { ...request.state, auth: { ...request.state.auth!, sessionId: "foreign" } },
  }), { status: 404 });
  await submitAdminAssistantBrowserTool({ ...request, body: outcome });
  assert.deepEqual(await execution, { status: "ok", page: original, output: outcome.output });

  const contextCall = Promise.withResolvers<AssistantBrowserToolRequest>();
  const contextReader = createAdminAssistantBrowserToolReader(request, (progress) => {
    if (progress.type === "client-tool") contextCall.resolve(progress);
  }, request.signal);
  const discovery = readContext({ op: "read" }, { agent: adminAssistantAgent, readClientTool: contextReader });
  const discoveryEvent = await contextCall.promise;
  const actions = {
    "report.1.readDataset": { description: "Read report rows.", inputSchema: {}, readOnly: true },
    "report.1.setDateRange": { description: "Change report dates.", inputSchema: {}, readOnly: false },
  };
  await submitAdminAssistantBrowserTool({
    ...request,
    body: { callId: discoveryEvent.callId, kind: "context", status: "ok", page: original, scope, actions },
  });
  assert.deepEqual(await discovery, { status: "ok", page: original, scope, actions });

  const { submitAdminAssistantBrowserTool: submitFromOtherInstance } =
    await import(new URL("../../../packages/service/features/admin/assistant/browser-tools.ts?other-instance", import.meta.url).href);
  await testContext.test("a committed local receipt needs no result query and a remote receipt uses the polling fallback", async (receiptTest) => {
    receiptTest.mock.timers.enable({ apis: ["setTimeout"] });
    const prepare = database.prepare.bind(database);
    let resultReads = 0;
    receiptTest.mock.method(database, "prepare", (sql: string) => {
      if (/^select\b.*result_json/i.test(sql)) resultReads++;
      return prepare(sql);
    });
    const expected = { status: "ok", page: original };
    const lifetime = new AbortController();
    try {
      for (const submit of [submitAdminAssistantBrowserTool, submitFromOtherInstance]) {
        const ready = Promise.withResolvers<AssistantBrowserToolRequest>();
        const read = createAdminAssistantBrowserToolReader(request, (event) => {
          if (event.type === "client-tool") ready.resolve(event);
        }, lifetime.signal)("page");
        const event = await ready.promise;
        await submit({ ...request, body: { ...expected, kind: "page", callId: event.callId } });
        assert.equal(resultReads, 0);
        if (submit === submitFromOtherInstance) receiptTest.mock.timers.tick(250);
        const result = await Promise.race([
          read,
          new Promise<null>((resolve) => setImmediate(() => resolve(null))),
        ]);
        assert.deepEqual(result, expected);
      }
      assert.equal(resultReads, 1);
    } finally {
      lifetime.abort();
    }
  });

  await testContext.test("a live interaction keeps its chat stream active while waiting for the browser", async (interactionTest) => {
    interactionTest.mock.timers.enable({ apis: ["setInterval"] });
    const interactionOutput = { interactionId: crypto.randomUUID(), status: "submitted", content: "Fixture title" };
    const chatContext = {
      ...context,
      body: { messages: [{ role: "user", content: "Ask for a title" }], page: original, liveBrowserTools: true },
      app: {
        ...context.app,
        async ai() {
          return { async run(input: AIRunInput) {
            const receipt = await readContext({
              op: "execute", scope, action: "requestUserInteraction", args: { kind: "text", message: "Enter a title" },
            }, { agent: adminAssistantAgent, readClientTool: input.readClientTool });
            assert.deepEqual(receipt, { status: "ok", page: original, output: interactionOutput });
            return { text: interactionOutput.content, finishReason: "stop" };
          } };
        },
      },
    };
    const chat = await chatWithAdminAssistant(chatContext as unknown as RequestContext, adminAssistantAgent, adminAssistantToolKeys,
      undefined, createAdminAssistantBrowserToolReader) as unknown as Response;
    const reader = chat.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      const event = JSON.parse((await reader.read()).value!) as AssistantBrowserToolRequest;
      assert.ok(event.expiresAt! - Date.now() >= 120_000);
      interactionTest.mock.timers.tick(15_000);
      const heartbeat = await Promise.race([reader.read(), new Promise<null>((resolve) => setImmediate(() => resolve(null)))]);
      assert.equal(heartbeat?.value, "\n");
      await submitAdminAssistantBrowserTool({
        ...request,
        body: { callId: event.callId, kind: "context", status: "ok", page: original, output: interactionOutput },
      });
      assert.deepEqual(JSON.parse((await reader.read()).value!), { type: "done", output: interactionOutput.content });
      assert.equal((await reader.read()).done, true);
    } finally {
      await reader.cancel();
    }
  });

  const zero = () => database.prepare("select count(*) as total from admin_assistant_tool_calls").first<{ total: number }>();
  assert.equal((await zero())?.total, 0);
  const abort = new AbortController();
  const cancelled = createAdminAssistantBrowserToolReader(request, () => abort.abort(), abort.signal);
  assert.deepEqual(await cancelled("page"), { status: "unavailable" });
  assert.equal((await zero())?.total, 0);
  let timedOutCall: string | undefined;
  const timedOut = createAdminAssistantBrowserToolReader(request, (event) => {
    if (event.type === "client-tool") timedOutCall = event.callId;
  }, new AbortController().signal);
  assert.deepEqual(await timedOut("page"), { status: "unavailable" });
  assert.ok(timedOutCall);
  await assert.rejects(() => submitAdminAssistantBrowserTool({
    ...request,
    body: { callId: timedOutCall, kind: "page", status: "ok", page: original },
  }), { status: 404 });
  assert.equal((await zero())?.total, 0);

  const productionNow = Date.now;
  let now = productionNow();
  testContext.mock.method(Date, "now", () => now);
  const eventReady = Promise.withResolvers<AssistantBrowserToolRequest>();
  const readAtDeadline = createAdminAssistantBrowserToolReader(request, (event) => {
    if (event.type === "client-tool") eventReady.resolve(event);
  }, new AbortController().signal);
  const finalResult = readAtDeadline("page");
  const deadlineEvent = await eventReady.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  const submitted = await submitFromOtherInstance({
    ...request,
    body: { callId: deadlineEvent.callId, kind: "page", status: "ok", page: original },
  }) as unknown as Response;
  assert.equal(submitted.status, 200);
  now += 5_001;
  assert.deepEqual(await finalResult, { status: "ok", page: original });
  assert.equal((await zero())?.total, 0);
});

test("common AI tools are registered and the clock reads the supplied time", async () => {
  const catalog = await describeAI(appAI, config);
  assert.deepEqual(catalog.tools.map((tool) => tool.key), [...commonAIToolKeys, ...chatAIToolKeys, ...cmsAIToolKeys, ...adminAssistantToolKeys].sort());
  assert.deepEqual(readClock(new Date("2026-01-02T03:04:05.000Z")), {
    iso: "2026-01-02T03:04:05.000Z",
    unixMs: Date.parse("2026-01-02T03:04:05.000Z"),
  });
});

test("Admin assistant guide tool reads the registered guide through a slug-bound ticket", async (testContext) => {
  const crypto = createCryptoService({ appKey: "fixture-key-for-assistant-docs-only" });
  const app = {
    crypto: async () => crypto,
    platform: {
      appName: "Sitenera",
      deployment: "standalone",
      mode: "development",
      environment: { SERVICE_ORIGINS: "https://service.example" },
    } satisfies RequestContext["app"]["platform"],
  };
  async function start(server: Server) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    testContext.after(() => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    ));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  let checks = 0;
  const serviceOrigin = await start(createServer(async (request, response) => {
    assert.equal(request.url, "/_/public/admin-assistant/guide-check");
    assert.equal(request.method, "POST");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { slug, ticket } = JSON.parse(Buffer.concat(chunks).toString());
    checks++;
    response.writeHead(await verifyAssistantGuideTicket(app, slug, ticket) ? 204 : 404).end();
  }));
  const documents = {
    "/llms.txt": "# Index\n- [Storage](/llms/storage.txt)",
    "/llms/queue.txt": "# Queue fixture",
    "/llms/storage.txt": "# Storage fixture",
  };
  const read = createAgentDocumentHandler({ serviceOrigin, documents });
  let unavailableGuides = false;
  const adminOrigin = await start(createServer(async (request, response) => {
    if (unavailableGuides) {
      if (request.url === "/llms/assistant/index.txt") return response.writeHead(404).end();
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<html>Not a guide</html>");
    }
    const result = await read(request.url!, request.method!, request.headers.authorization ?? null);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(await result.text());
  }));
  const request = {
    headers: new Headers({ origin: adminOrigin }),
    app: { platform: { environment: { SERVICE_ORIGINS: `${serviceOrigin},${adminOrigin}` } } },
  } as unknown as RequestContext;
  const guideOrigin = readAdminAssistantGuideOrigin(request);
  assert.equal(guideOrigin, adminOrigin);
  assert.equal(readAdminAssistantGuideOrigin({ ...request, headers: new Headers({ origin: serviceOrigin }) }), undefined);
  assert.equal(readAdminAssistantGuideOrigin({ ...request, headers: new Headers({ origin: "https://unlisted.example" }) }), undefined);
  const { tools } = await adminAssistantTools.load();
  const tool = await tools.find(({ key }) => key === "admin.assistant.guide")!.create(app);
  assert.deepEqual(await tool({}, { agent: adminAssistantAgent, context: { guideOrigin, page: { guideSlug: "queue" } } }), {
    status: "available", slug: "queue", text: "# Queue fixture", truncated: false, source: "snapshot",
  });
  const liveStorage = { pageId: "internal-storage", guideSlug: "storage" };
  assert.deepEqual(await tool({}, {
    agent: adminAssistantAgent, context: { guideOrigin, page: { guideSlug: "queue" } },
    readClientTool: async (kind, input) => {
      assert.equal(kind, "page");
      assert.equal(input, undefined);
      return { status: "ok", page: liveStorage };
    },
  }), { status: "available", slug: "storage", text: "# Storage fixture", truncated: false });
  assert.deepEqual(await tool({}, {
    agent: adminAssistantAgent, context: { guideOrigin, page: { guideSlug: "queue" } },
    readClientTool: async () => ({ status: "page_changed", page: liveStorage }),
  }), { status: "page_changed", page: liveStorage });
  assert.deepEqual(await tool({}, {
    agent: adminAssistantAgent, context: { guideOrigin, page: { guideSlug: "queue" } },
    readClientTool: async () => ({ status: "unavailable" }),
  }), { status: "available", slug: "queue", text: "# Queue fixture", truncated: false, source: "snapshot" });
  assert.deepEqual(await tool({ slug: "index" }, { agent: adminAssistantAgent, context: { guideOrigin } }), {
    status: "available", slug: "index", text: "# Index\n- [Storage](/llms/storage.txt)", truncated: false,
  });
  assert.deepEqual(await tool({ slug: "missing" }, { agent: adminAssistantAgent, context: { guideOrigin } }), {
    status: "unavailable", slug: "missing", reason: "guide_404",
  });
  const ticket = await issueAssistantGuideTicket(app, "queue");
  assert.equal(await verifyAssistantGuideTicket({
    ...app,
    platform: { ...app.platform, environment: { SERVICE_ORIGINS: "https://other-service.example" } },
  }, "queue", ticket), false);
  const headers = { Authorization: `Bearer ${ticket}` };
  assert.equal((await fetch(`${adminOrigin}/llms/assistant/storage.txt`, { headers })).status, 404);
  assert.equal((await fetch(`${adminOrigin}/llms/queue.txt`, { headers })).status, 404);
  assert.equal((await fetch(`${adminOrigin}/llms/assistant/queue.txt`)).status, 404);
  const expired = await issueAssistantGuideTicket(app, "queue", Date.now() - 31_000);
  assert.equal((await fetch(`${adminOrigin}/llms/assistant/queue.txt`, { headers: { Authorization: `Bearer ${expired}` } })).status, 404);
  assert.equal(checks, 6);
  const privateIndex = `${adminOrigin}/llms/assistant/index.txt`;
  assert.equal((await fetch(privateIndex)).status, 404);
  assert.equal((await fetch(privateIndex, { headers })).status, 404);
  assert.equal((await fetch(`${adminOrigin}/llms/_assistant/queue.txt`, { headers })).status, 404);
  const indexTicket = await issueAssistantGuideTicket(app, "index");
  const indexHeaders = { Authorization: `Bearer ${indexTicket}` };
  assert.equal((await fetch(`${adminOrigin}/llms.txt`, { headers: indexHeaders })).status, 404);
  assert.equal((await fetch(`${adminOrigin}/llms/assistant/queue.txt`, { headers: indexHeaders })).status, 404);

  const chatApp = {
    ...app,
    platform: { ...app.platform, environment: { SERVICE_ORIGINS: `https://service.example,${adminOrigin}` } },
  };
  let modelCalls = 0;
  let modelError: unknown;
  let livePageReads = 0;
  const ai = createAIService({
    app: chatApp,
    registry: appAI,
    getConfig: async () => ({
      ...config,
      async get(key): Promise<ConfigRecord | undefined> {
        const record = { key, encoding: "json-row", visibility: "private", version: 1, updatedAt: "2026-01-01T00:00:00Z" } as const;
        if (key === "ai.agent.admin.assistant") return { ...record, value: { tools: [], maxSteps: 1, instructions: "Saved operator settings." } };
        if (key === "ai.provider.default") return { ...record, value: { apiKey: "fixture-provider-key" } };
      },
    }),
    providers: {
      create: () => ({
        async generateText(input) {
          modelCalls++;
          const { docs } = JSON.parse(input.messages!.at(-1)!.content);
          const readGuide = input.tools.find(({ name }) => name === "admin_assistant_guide")!.execute;
          if (unavailableGuides) {
            assert.equal(docs.index.reason, "guide_404");
            assert.equal(docs.currentGuide.reason, "invalid_document");
            return { text: "The supplied guides could not be verified.", model: "fixture", finishReason: "stop", usage: {} };
          }
          if (docs.currentGuide.truncated) {
            documents["/llms/queue.txt"] = "# Recovered Queue guide";
            assert.deepEqual(await readGuide({ slug: "queue" }, {}), {
              status: "available", slug: "queue", text: "# Recovered Queue guide", truncated: false,
            });
            return { text: "Recovered guide.", model: "fixture", finishReason: "stop", usage: {} };
          }
          assert.match(docs.index.text, /Storage\]\(\/llms\/storage.txt/);
          assert.equal(docs.currentGuide.text, "# Queue fixture");
          assert.match(input.system, /Saved operator settings/);
          assert.match(input.system, /docs.index/);
          assert.match(input.system, /when the operator explicitly asks to use the guide tool/);
          assert.match(input.system, /reuse the latest discovered scope/i);
          assert.match(input.system, /readActions.*independent read-only actions/);
          assert.doesNotMatch(input.system, /\p{Script=Han}/u);
          assert.equal(input.maxSteps, 6);
          assert.match(input.finalAnswerInstructions ?? "", /could not be verified/);
          assert.deepEqual(input.tools.map(({ name }) => name), [
            "admin_assistant_guide", "admin_assistant_context", "admin_assistant_api_describe", "admin_assistant_api_call",
          ]);
          const before = checks;
          assert.deepEqual(await readGuide({}, { toolCallId: "implicit-guide" }), docs.currentGuide);
          assert.deepEqual(await readGuide({ slug: "queue" }, {}), docs.currentGuide);
          assert.equal(checks, before);
          assert.equal(livePageReads, 1);
          documents["/llms.txt"] = "# Refreshed index";
          assert.deepEqual(await readGuide({ slug: "index" }, {}), {
            status: "available", slug: "index", text: "# Refreshed index", truncated: false,
          });
          assert.deepEqual(await readGuide({ slug: "storage" }, {}), {
            status: "available", slug: "storage", text: "# Storage fixture", truncated: false,
          });
          return { text: "Reply grounded in the storage guide.", model: "fixture", finishReason: "stop", usage: {} };
        },
      }),
    },
  });
  const chatRequest = {
    ...request,
    body: { messages: [{ role: "user", content: "Which Storage API should I use?" }], page: { pageId: "internal-queue", feature: "queue", guideSlug: "queue" } },
    headers: new Headers({ origin: adminOrigin, accept: "application/x-ndjson" }),
    state: { auth: { audience: "admin", accountId: "admin-1", user: {} } },
    app: { ...chatApp, ai: async () => ({
      async run(input: AIRunInput) {
        try { return await ai.run(input); } catch (error) { modelError = error; throw error; }
      },
    }) },
    signal: new AbortController().signal,
    fail: failRequest,
    parse: parseRequest,
    stream: (body: ReadableStream<Uint8Array>, type: string) => new Response(body, { headers: { "content-type": type } }),
  } satisfies Pick<RequestContext, "fail" | "parse"> & Record<string, unknown>;
  const aiGate = Promise.withResolvers<void>();
  let aiStarted = false;
  const response = await chatWithAdminAssistant(
    {
      ...chatRequest,
      body: { ...chatRequest.body, liveBrowserTools: true },
      app: { ...chatRequest.app, ai: async () => {
        aiStarted = true;
        await aiGate.promise;
        return chatRequest.app.ai();
      } },
    } as unknown as RequestContext,
    adminAssistantAgent,
    adminAssistantChatToolKeys,
    readAdminAssistantGuideOrigin,
    () => async (kind, action, toolCallId) => {
      assert.equal(kind, "page");
      assert.equal(action, undefined);
      assert.equal(toolCallId, "implicit-guide");
      livePageReads++;
      return { status: "ok", page: chatRequest.body.page };
    },
    async (...args) => {
      assert.equal(aiStarted, true);
      return prepareAdminAssistantReference(...args);
    },
  ) as unknown as Response;
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const reference = await reader.read();
    assert.deepEqual(JSON.parse(reference.value!), { type: "reference", index: true, currentGuide: true });
    assert.equal(modelCalls, 0);
  } finally {
    aiGate.resolve();
  }
  const done = await reader.read();
  if (modelError) throw modelError;
  assert.deepEqual(JSON.parse(done.value!), { type: "done", output: "Reply grounded in the storage guide." });
  assert.equal((await reader.read()).done, true);
  assert.equal(modelCalls, 1);
  assert.equal(checks, 12);

  unavailableGuides = true;
  const unavailable = await chatWithAdminAssistant(
    chatRequest as unknown as RequestContext, adminAssistantAgent, adminAssistantChatToolKeys,
    readAdminAssistantGuideOrigin, undefined, prepareAdminAssistantReference,
  ) as unknown as Response;
  const failedReferences = (await unavailable.text()).trim().split("\n").map((line) => JSON.parse(line));
  if (modelError) throw modelError;
  assert.deepEqual(failedReferences, [
    { type: "reference", index: false, indexIssue: "guide_404", currentGuide: false, currentGuideIssue: "invalid_document" },
    { type: "done", output: "The supplied guides could not be verified." },
  ]);

  unavailableGuides = false;
  documents["/llms/queue.txt"] = "# Queue\n" + "x".repeat(96 * 1024);
  const truncated = await chatWithAdminAssistant(
    chatRequest as unknown as RequestContext, adminAssistantAgent, adminAssistantChatToolKeys,
    readAdminAssistantGuideOrigin, undefined, prepareAdminAssistantReference,
  ) as unknown as Response;
  const recovered = await truncated.text();
  if (modelError) throw modelError;
  assert.match(recovered, /Recovered guide/);
  assert.equal(checks, 15);
});

test("common.net.request allows http responses and rejects other URLs", async () => {
  const publicLookup = async () => ["93.184.216.34"];
  const ok = await performNetRequest({
    url: "https://example.com/v1",
    method: "POST",
    headers: [{ name: "content-type", value: "application/json" }],
    body: "{}",
  }, undefined, async (url, init) => {
    assert.equal(url, "https://example.com/v1");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
    return new Response("ready", { status: 201 });
  }, publicLookup);
  assert.equal(ok.status, 201);
  assert.equal(ok.body, "ready");
  await assert.rejects(() => performNetRequest({ url: "file:///tmp/secret" }), /http or https/);
  await assert.rejects(
    () => performNetRequest({ url: "https://user:secret@example.com" }, undefined, async () => {
      throw new Error("fetch should not run");
    }),
    (error: unknown) => error instanceof AIError
      && error.message === "AI request URL cannot include a username or password",
  );
  await assert.rejects(() => performNetRequest({ url: "https://example.com", method: "GET", body: "{}" }, undefined, fetch, publicLookup), /cannot include a body/);
  await assert.rejects(
    () => performNetRequest({ url: "https://example.com", headers: [{ name: "Host", value: "evil.test" }] }, undefined, fetch, publicLookup),
    /not allowed/,
  );
  await assert.rejects(
    () => performNetRequest({
      url: "https://example.com",
      headers: [{ name: "x-token", value: "secret\u0000value" }],
    }, undefined, fetch, publicLookup),
    (error: unknown) => error instanceof AIError && error.message === "AI request header cannot be sent: x-token",
  );
  await assert.rejects(
    () => performNetRequest({ url: "http://127.0.0.1/" }, undefined, async () => {
      throw new Error("fetch should not run");
    }, publicLookup),
    (error: unknown) => error instanceof AIError && error.message === "AI request URL cannot target a private network",
  );
  await assert.rejects(
    () => performNetRequest({ url: "http://169.254.169.254/latest/meta-data/" }, undefined, async () => {
      throw new Error("fetch should not run");
    }, publicLookup),
    (error: unknown) => error instanceof AIError && error.message === "AI request URL cannot target a private network",
  );
  await assert.rejects(
    () => performNetRequest({ url: "http://metadata.internal/latest/" }, undefined, async () => {
      throw new Error("fetch should not run");
    }, async () => ["10.0.0.1"]),
    (error: unknown) => error instanceof AIError && error.message === "AI request URL cannot target a private network",
  );
  await assert.rejects(
    () => performNetRequest({ url: "http://missing.internal/" }, undefined, async () => {
      throw new Error("fetch should not run");
    }, async () => []),
    (error: unknown) => error instanceof AIError && error.message === "AI request URL cannot target a private network",
  );
});

test("provider test uses the saved key and reports the models status", async () => {
  const records: Record<string, { value: { apiKey: string } }> = {
    "ai.provider.default": { value: { apiKey: "saved-key" } },
  };
  const ai = createAIService({
    app: {},
    registry: appAI,
    getConfig: async () => ({
      async get(key: string) {
        const record = records[key];
        if (!record) return undefined;
        return {
          key,
          value: record.value,
          encoding: "json-row" as const,
          visibility: "private" as const,
          version: 1,
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
      },
      async set() {
        throw new Error("unused");
      },
      async delete() {
        return false;
      },
    }),
    providers: { create: () => { throw new Error("unused"); } },
  });
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.openai.com/v1/models");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer saved-key");
    return new Response("[]", { status: 200 });
  };
  try {
    assert.deepEqual(await ai.testProvider({
      key: "default",
      protocol: "openai",
      baseUrl: "",
      apiKey: "",
    }), { ok: true, status: 200 });
    globalThis.fetch = async () => new Response("", { status: 401 });
    await assert.rejects(() => ai.testProvider({
      key: "default",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "typed-key",
    }), (error: unknown) => error instanceof AIError && /rejected the key/.test(error.message));
    globalThis.fetch = async (input) => {
      assert.equal(String(input), "https://api.openai.com/v1/models");
      return new Response("[]", { status: 200 });
    };
    assert.deepEqual(await ai.testProvider({
      key: "default",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1//",
      apiKey: "typed-key",
    }), { ok: true, status: 200 });
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), "https://api.anthropic.com/v1/models");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("x-api-key"), "typed-key");
      assert.equal(headers.get("anthropic-version"), "2023-06-01");
      assert.equal(headers.get("authorization"), null);
      return new Response("[]", { status: 200 });
    };
    assert.deepEqual(await ai.testProvider({
      key: "default",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com/",
      apiKey: "typed-key",
    }), { ok: true, status: 200 });
    globalThis.fetch = async () => {
      throw new Error("invalid URL must not be requested");
    };
    for (const baseUrl of [
      "not a url",
      "https://@example.com/v1",
      "https://example.com/v1?",
      "https://example.com/v1#",
    ]) {
      await assert.rejects(() => ai.testProvider({
        key: "default",
        protocol: "openai",
        baseUrl,
        apiKey: "typed-key",
      }), (error: unknown) => error instanceof AIError && /Invalid AI provider baseUrl/.test(error.message));
    }
    await assert.rejects(() => ai.testProvider({
      key: "default",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "bad\nkey",
    }), (error: unknown) => error instanceof AIError && /single line/.test(error.message));
    await assert.rejects(() => probeAIProvider({
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "bad\u0000key",
      fetchImpl: async () => {
        throw new Error("invalid key must not be requested");
      },
    }), (error: unknown) => {
      return error instanceof AIError
        && error.message === "AI provider apiKey contains a character that cannot be sent";
    });
    delete records["ai.provider.default"];
    await assert.rejects(() => ai.testProvider({
      key: "default",
      protocol: "openai",
      baseUrl: "",
      apiKey: "",
    }), AINotConfiguredError);
  } finally {
    globalThis.fetch = original;
  }
});

test("tool test runs the registered tool with JSON input", async () => {
  const ai = createAIService({
    app: {},
    registry: appAI,
    getConfig: async () => config,
    providers: { create: () => { throw new Error("unused"); } },
  });
  const clock = JSON.parse((await ai.testTool({ key: "common.clock.now", input: "{}" })).output) as {
    iso: string;
    unixMs: number;
  };
  assert.equal(typeof clock.iso, "string");
  assert.equal(typeof clock.unixMs, "number");
  const id = JSON.parse((await ai.testTool({ key: "common.id.uuid", input: " {} " })).output) as { id: string };
  assert.match(id.id, /^[0-9a-f-]{36}$/);
  const invalid = JSON.parse((await ai.testTool({ key: "common.clock.now", input: "[]" })).output) as { error: string };
  assert.equal(typeof invalid.error, "string");
  await assert.rejects(
    () => ai.testTool({ key: "common.clock.now", input: "not json" }),
    (error: unknown) => error instanceof AIError && error.message === "AI tool input must be JSON",
  );
  await assert.rejects(
    () => ai.testTool({ key: "missing.tool", input: "{}" }),
    (error: unknown) => error instanceof AIError && /not registered/.test(error.message),
  );
});

test("cms.site.get reports a missing site", async () => {
  const ai = createAIService({
    app: {
      async database() {
        return {
          prepare() {
            return {
              bind() {
                return this;
              },
              async first() {
                return null;
              },
              async all() {
                return { results: [] };
              },
              async run() {
                return { success: true };
              },
            };
          },
          async batch() {
            return [];
          },
        };
      },
    },
    registry: appAI,
    getConfig: async () => config,
    providers: { create: () => { throw new Error("unused"); } },
  });
  const missing = JSON.parse((await ai.testTool({
    key: "cms.site.get",
    input: "{}",
  })).output) as { error: string };
  assert.equal(missing.error, "CMS site not found");
});
