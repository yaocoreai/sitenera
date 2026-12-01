import { orm } from "@platform/database/builder.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { digestAgentToken, readAgentPrincipalByHash } from "../agent/service.ts";
import { adminAssistantBridgeTicketTable } from "../tables.ts";
import { createAdminAssistantApiCaller } from "./api.ts";
import { assistantGuideSlug, readAdminAssistantGuideOrigin } from "./guides.ts";
import { pageActionArgsLimit } from "./page-action-args.mjs";

const challengeLifetimeMs = 120_000;
const ticketLifetimeMs = 30_000;
const requestPurpose = "admin.assistant.bridge.request";
const ticketPurpose = "admin.assistant.bridge.ticket";
const ticketPattern = /^abt-([0-9a-f-]{36})\.[0-9a-f-]{36}$/;

export const bridgeValidator = defineValidator((s) => {
  const request = s.discriminatedUnion("op", {
    list: s.object({ op: s.literal("list") }),
    call: s.object({
      op: s.literal("call"),
      name: s.string().min(1).max(64),
      args: s.record(s.string(), s.json()),
      guideSlug: s.string().min(1).max(128).pattern(assistantGuideSlug).optional(),
    }),
  });
  return {
    challenge: s.object({ pageInstance: s.string().uuid(), request }),
    issue: s.object({ challenge: s.string().uuid() }),
    tool: s.object({
      pageInstance: s.string().uuid(),
      request,
      ticket: s.string().min(1).max(128),
    }),
  };
});

type ChallengeInput = ReturnType<typeof bridgeValidator.challenge.parse>;
type ToolInput = ReturnType<typeof bridgeValidator.tool.parse>;

export function requireAssistantBrowser(ctx: RequestContext) {
  const auth = ctx.state.auth;
  const callRoute = createAdminAssistantApiCaller(ctx, ctx.signal);
  if (!auth || !callRoute) ctx.fail(401, "auth_session_invalid", "An administrator session is required");
  const origin = readAdminAssistantGuideOrigin(ctx);
  if (!origin) ctx.fail(403, "assistant_origin_required", "A configured Admin origin is required");
  return { auth, callRoute, origin };
}

function serializeRequest(ctx: RequestContext, request: ChallengeInput["request"]) {
  if (request.op === "call") {
    const executeContext = request.name === "admin_assistant_context" && request.args.op === "execute";
    const maximum = executeContext ? pageActionArgsLimit(request.args.action) + 1_024 : 9_216;
    if (JSON.stringify(request.args).length > maximum) ctx.fail(400, "invalid_input", "Tool arguments are too large");
  }
  return JSON.stringify(request);
}

export async function createAssistantBridgeChallenge(ctx: RequestContext) {
  const { auth, origin } = requireAssistantBrowser(ctx);
  const { pageInstance, request } = ctx.parse(bridgeValidator.challenge, ctx.body ?? {}, "body");
  const requestHash = await (await ctx.app.crypto()).digest(serializeRequest(ctx, request), requestPurpose);
  const database = await ctx.app.database();
  const table = () => orm(database).table(adminAssistantBridgeTicketTable.name);
  const challenge = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = new Date(now + challengeLifetimeMs).toISOString();
  await database.batch([
    table().where("expires_at", "<=", new Date(now).toISOString()).delete().statement(),
    table().insert({
      id: challenge, account_id: auth.accountId, session_id: auth.sessionId,
      page_instance: pageInstance, origin, request_hash: requestHash, expires_at: expiresAt,
    }).statement(),
  ]);
  ctx.header("cache-control", "no-store");
  return ctx.json({ challenge, expiresAt });
}

export async function issueAssistantBridgeTicket(ctx: RequestContext) {
  const auth = ctx.state.auth;
  const bearer = /^Bearer\s+(\S+)$/i.exec(ctx.headers.get("authorization")?.trim() ?? "")?.[1];
  if (auth?.audience !== "admin" || !bearer?.startsWith("agt-")) {
    ctx.fail(403, "assistant_agent_key_required", "An Agent key is required");
  }
  const { challenge } = ctx.parse(bridgeValidator.issue, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const claim = () => orm(database).table(adminAssistantBridgeTicketTable.name)
    .where("id", challenge)
    .where("account_id", auth.accountId)
    .where("expires_at", ">", new Date().toISOString())
    .whereNull("ticket_hash");
  const row = await claim().select("expires_at").first<{ expires_at: string }>();
  if (!row) ctx.fail(403, "assistant_challenge_invalid", "The challenge is invalid, expired or already exchanged");
  const ticket = `abt-${challenge}.${crypto.randomUUID()}`;
  const [ticketHash, credentialHash] = await Promise.all([
    (await ctx.app.crypto()).digest(ticket, ticketPurpose),
    digestAgentToken(ctx.app, bearer),
  ]);
  const expiresAt = new Date(Math.min(Date.parse(row.expires_at), Date.now() + ticketLifetimeMs)).toISOString();
  const update = await claim().update({
    ticket_hash: ticketHash, agent_credential_hash: credentialHash, expires_at: expiresAt,
  }).run();
  if (update.rowsWritten !== 1) ctx.fail(403, "assistant_challenge_invalid", "The challenge is invalid, expired or already exchanged");
  ctx.header("cache-control", "no-store");
  return ctx.json({ ticket, expiresAt });
}

export async function consumeAssistantBridgeTicket(
  ctx: RequestContext,
  input: ToolInput,
  { auth, origin }: ReturnType<typeof requireAssistantBrowser>,
) {
  const id = ticketPattern.exec(input.ticket)?.[1];
  if (!id) ctx.fail(403, "assistant_ticket_invalid", "The assistant ticket is invalid or expired");
  const serviceCrypto = await ctx.app.crypto();
  const [requestHash, ticketHash] = await Promise.all([
    serviceCrypto.digest(serializeRequest(ctx, input.request), requestPurpose),
    serviceCrypto.digest(input.ticket, ticketPurpose),
  ]);
  const database = await ctx.app.database();
  const claim = () => orm(database).table(adminAssistantBridgeTicketTable.name)
    .where("id", id)
    .where("account_id", auth.accountId)
    .where("session_id", auth.sessionId)
    .where("page_instance", input.pageInstance)
    .where("origin", origin)
    .where("request_hash", requestHash)
    .where("ticket_hash", ticketHash)
    .where("expires_at", ">", new Date().toISOString());
  const issued = await claim().select("agent_credential_hash").first<{ agent_credential_hash: string | null }>();
  if (!issued?.agent_credential_hash) ctx.fail(403, "assistant_ticket_invalid", "The assistant ticket is invalid or expired");
  const issuer = await readAgentPrincipalByHash(ctx.app, issued.agent_credential_hash);
  if (issuer?.accountId !== auth.accountId) ctx.fail(403, "assistant_ticket_invalid", "The assistant ticket is invalid or expired");
  const deleted = await claim().where("agent_credential_hash", issued.agent_credential_hash).delete().run();
  if (deleted.rowsWritten !== 1) ctx.fail(403, "assistant_ticket_invalid", "The assistant ticket is invalid or expired");
}
