import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { pageActionArgsLimit } from "../../../../packages/service/features/admin/assistant/page-action-args.mjs";

const jsonObject = z.record(z.string(), z.json());
const actionSchema = z.object({
  title: z.string().optional(),
  description: z.string(),
  inputSchema: jsonObject,
  outputSchema: jsonObject.optional(),
  effect: z.enum(["read", "interface", "draft", "commit", "unclassified"]).optional(),
  readOnly: z.boolean().optional(),
});
const resultSchema = z.object({
  status: z.enum(["ok", "unavailable", "page_changed", "invalid_args", "awaiting_confirmation", "failed"]),
  scope: z.uuid().optional(),
  page: jsonObject.nullable().optional(),
  context: jsonObject.optional(),
  actions: z.record(z.string(), actionSchema).optional(),
  outcome: z.enum(["requested", "applied_to_draft", "unchanged"]).optional(),
  output: z.json().optional(),
});

export function createAdminMcpServer(invoke) {
  const server = new McpServer({ name: "sitenera-admin", version: "1.0.0" });
  async function run(args, signal) {
    let result;
    try {
      result = resultSchema.parse(await invoke(args, signal));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Admin connection failed.";
      return { isError: true, content: [{ type: "text", text: message }] };
    }
    return {
      structuredContent: result,
      content: [{ type: "text", text: JSON.stringify(result) }],
      ...(result.status === "ok" || result.status === "awaiting_confirmation" ? {} : { isError: true }),
    };
  }
  server.registerTool("admin_page_inspect", {
    title: "Inspect active Admin page",
    description: "Find the Form, Data, Table, Report and other tools available in the connected Admin tab. Use the returned scope and action definitions to call tools. Use readActionCatalog if the action list is paged.",
    inputSchema: z.strictObject({}),
    outputSchema: resultSchema,
    annotations: { readOnlyHint: true },
  }, (_args, { signal }) => run({ op: "read" }, signal));
  server.registerTool("admin_page_call", {
    title: "Call an active Admin action",
    description: "Call an action announced by admin_page_inspect or readActionCatalog using its input schema and scope. Check its effect and result. Actions marked as requested need a fresh read to verify the result.",
    inputSchema: z.strictObject({
      scope: z.uuid(), action: z.string().min(1).max(64), args: jsonObject,
    }).refine(({ action, args }) => JSON.stringify(args).length <= pageActionArgsLimit(action),
      { path: ["args"], message: "Page action arguments are too large" }),
    outputSchema: resultSchema,
  }, (args, { signal }) => run({ op: "execute", ...args }, signal));
  return server;
}

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const callTimeoutMs = 25_000;
const pendingCallsKey = JSON.stringify("sitenera.admin.mcp.pending");
const debuggerTargets = z.array(z.object({
  type: z.string(), id: z.string(), url: z.string(), webSocketDebuggerUrl: z.string().optional(),
}));

function pageChanged(reason) {
  return { status: "page_changed", output: { reason } };
}

function httpUrl(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Set ${name} to an absolute URL.`); }
  if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname)))) {
    throw new Error(`Use HTTPS or loopback HTTP for ${name}.`);
  }
  return url;
}

function evaluate(socket, expression, id, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.removeEventListener("message", receive);
      socket.removeEventListener("close", closed);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); reject(new Error("Admin browser request timed out or was cancelled.")); };
    const closed = () => { cleanup(); reject(new Error("The Admin browser connection closed.")); };
    const receive = ({ data }) => {
      let reply;
      try { reply = JSON.parse(data); } catch { return; }
      if (reply.id !== id) return;
      cleanup();
      if (reply.error || reply.result?.exceptionDetails) {
        reject(new Error("The Admin browser call failed. Check the tab, login session, and agent credential. Reinspect before retrying a write."));
      } else {
        resolve(reply.result?.result?.value);
      }
    };
    if (signal.aborted) { abort(); return; }
    socket.addEventListener("message", receive);
    socket.addEventListener("close", closed);
    signal.addEventListener("abort", abort, { once: true });
    try {
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    } catch {
      closed();
    }
  });
}

async function connectDebugger(url, signal) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.removeEventListener("error", fail);
      socket.removeEventListener("close", fail);
      socket.removeEventListener("open", ready);
      signal.removeEventListener("abort", fail);
    };
    const fail = () => { cleanup(); socket.close(); reject(new Error("Could not connect to the local browser debugger.")); };
    const ready = () => { cleanup(); resolve(); };
    if (signal.aborted) { fail(); return; }
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener("close", fail, { once: true });
    socket.addEventListener("open", ready, { once: true });
    signal.addEventListener("abort", fail, { once: true });
  });
  return socket;
}

export function createAdminBrowserInvoker(env) {
  const debuggerOrigin = httpUrl(env.SITENERA_ADMIN_DEBUGGER_URL ?? "http://127.0.0.1:9222", "SITENERA_ADMIN_DEBUGGER_URL");
  if (debuggerOrigin.protocol !== "http:" || !loopback.has(debuggerOrigin.hostname)) throw new Error("The browser debugger must use loopback HTTP.");
  const tab = httpUrl(env.SITENERA_ADMIN_TAB_URL, "SITENERA_ADMIN_TAB_URL");
  const service = httpUrl(env.SITENERA_ORIGIN, "SITENERA_ORIGIN");
  if (!/^agt-\S+$/.test(env.AGENT_TOKEN ?? "")) throw new Error("Set AGENT_TOKEN to the Agent key for the signed-in administrator.");
  let bound;
  return async (args, abortSignal) => {
    const staleScope = (binding) => args.op === "execute" && (!binding?.scope || binding !== bound || args.scope !== binding.scope);
    if (staleScope(bound)) return pageChanged("action_scope_changed");
    const deadline = Date.now() + callTimeoutMs;
    const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(callTimeoutMs)]);
    const requestBinding = bound;
    let targets;
    try {
      const response = await fetch(new URL("/json/list", debuggerOrigin), { signal, redirect: "error" });
      if (!response.ok) throw new Error();
      targets = debuggerTargets.parse(await response.json()).filter(({ type }) => type === "page");
    } catch {
      signal.throwIfAborted();
      throw new Error("Could not read tabs from the local browser debugger. Check SITENERA_ADMIN_DEBUGGER_URL.");
    }
    if (staleScope(requestBinding)) return pageChanged("action_scope_changed");
    let target = targets.find(({ id }) => id === bound?.id);
    if (!target) {
      if (args.op === "execute") return pageChanged("browser_tab_changed");
      const matches = targets.filter(({ url }) => url === tab.href);
      if (matches.length !== 1) throw new Error("Open one Admin tab matching SITENERA_ADMIN_TAB_URL in the local debug browser.");
      [target] = matches;
    }
    if (new URL(target.url).origin !== tab.origin) return pageChanged("browser_origin_changed");
    const url = new URL(target.webSocketDebuggerUrl);
    if (url.protocol !== "ws:" || url.host !== debuggerOrigin.host || url.username || url.password ||
        url.pathname !== `/devtools/page/${target.id}` || url.search || url.hash) throw new Error("Invalid local browser debugger target.");
    if (bound?.id !== target.id) bound = { id: target.id, scope: undefined };
    const connected = bound;
    const socket = await connectDebugger(url, signal);
    const request = { name: "admin_assistant_context", args };
    const origin = JSON.stringify(tab.origin);
    const run = (method, input, id) => evaluate(socket, `(async () => {
      if (location.origin !== ${origin} || window.CMSAgent?.version !== 2) {
        throw new Error("Admin bridge unavailable");
      }
      return window.CMSAgent[${JSON.stringify(method)}](${JSON.stringify(input)});
    })()`, id, signal);
    try {
      if (staleScope(connected)) return pageChanged("action_scope_changed");
      const { challenge } = z.object({ challenge: z.uuid() }).parse(await run("createChallenge", { op: "call", ...request }, 1));
      if (staleScope(connected)) return pageChanged("action_scope_changed");
      const response = await fetch(new URL("/_/admin/admin-assistant/ticket", service), {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${env.AGENT_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ challenge }),
      });
      if (!response.ok) throw new Error(`The Service rejected the Admin bridge ticket request (HTTP ${response.status}).`);
      const { data: { ticket } } = z.object({ data: z.object({ ticket: z.string().startsWith("abt-") }) }).parse(await response.json());
      if (staleScope(connected)) return pageChanged("action_scope_changed");
      const callId = JSON.stringify(crypto.randomUUID());
      let result;
      try {
        result = await evaluate(socket, `(async () => {
          if (location.origin !== ${origin} || window.CMSAgent?.version !== 2) throw new Error("Admin bridge unavailable");
          const remaining = ${deadline} - Date.now();
          if (remaining <= 0) throw new Error("Admin call expired");
          const key = Symbol.for(${pendingCallsKey});
          const pending = window[key] ??= new Map();
          const controller = new AbortController();
          pending.set(${callId}, controller);
          try {
            return await window.CMSAgent.callTool(${JSON.stringify({ ...request, ticket })},
              AbortSignal.any([controller.signal, AbortSignal.timeout(remaining)]));
          } finally {
            pending.delete(${callId});
            if (!pending.size) delete window[key];
          }
        })()`, 2, signal);
      } catch (error) {
        if (signal.aborted) await evaluate(socket, `(() => {
          if (location.origin === ${origin}) window[Symbol.for(${pendingCallsKey})]?.get(${callId})?.abort();
        })()`, 3, AbortSignal.timeout(500)).catch(() => {});
        throw error;
      }
      if (args.op === "read" && bound === connected) connected.scope = result?.status === "ok" ? result.scope : undefined;
      return result;
    } finally {
      socket.close();
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = createAdminMcpServer(createAdminBrowserInvoker(process.env));
    await server.connect(new StdioServerTransport());
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Admin MCP startup failed.");
    process.exitCode = 1;
  }
}
