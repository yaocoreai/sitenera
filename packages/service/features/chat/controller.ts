import { AIError } from "../../common/ai/service.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { analyticsMaxRangeDays, localDaySpan } from "../analytics/service.ts";
import { readPreviewTicket, resolveRequestSite, verifyEditorTicket } from "../cms/service.ts";
import { cardActivityInputs, recordChatActivity, ticketActivityInputs, type ChatActivitySource } from "./activity.ts";
import { ChatError } from "./errors.ts";
import { previewChat } from "./preview.ts";
import { readChatActivity } from "./report.ts";
import {
  answerChatOption,
  beginChatMessage,
  chooseChatCard,
  deleteChatConversation,
  deleteChatMessage,
  deleteChatSubmission,
  listChatConversations,
  listChatMessages,
  resolveChatMessages,
  listChatSubmissions,
  markChatConversation,
  markChatSubmission,
  previewChatMessage,
  openChatTicket,
  readAdminChatSettings,
  readChatConversation,
  saveChatMessage,
  streamChatReply,
  submitChatCard,
  writeAdminChatSettings,
  type ChatVisitorEvent,
} from "./service.ts";
import { assertChatSite } from "./settings.ts";
import { chatValidator } from "./validator.ts";

export async function openPublicChatTicket(ctx: RequestContext) {
  if (await skipVisitor(ctx)) return ctx.json({ enabled: false });
  const body = ctx.parse(chatValidator.ticket, ctx.body ?? {}, "body");
  const target = await chatTarget(ctx);
  if (!target) return ctx.json({ enabled: false });
  const { site, preview } = target;
  try {
    if (preview) return ctx.json(await preview.open(body));
    const opened = await openChatTicket(await ctx.app.database(), await ctx.app.config(), {
      siteId: site.siteId,
      ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
      ...(body.locale ? { locale: body.locale } : {}),
      ...(body.path ? { path: body.path } : {}),
      mode: ctx.app.platform.mode,
      ...(body.ticket ? { ticket: body.ticket } : {}),
      ...(body.greet === false ? { greet: false } : {}),
      store: body.store === true,
    });
    await recordChatActivity(activityOf(ctx), ticketActivityInputs({
      store: body.store === true,
      ...(body.ticket ? { requestedTicket: body.ticket } : {}),
      openedTicket: opened.ticket,
      ...(body.path ? { path: body.path } : {}),
      ...(body.locale ? { locale: body.locale } : {}),
      messages: opened.messages,
    }));
    return ctx.json(opened);
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function answerPublicChatOption(ctx: RequestContext) {
  if (await skipVisitor(ctx)) ctx.fail(400, "chat_closed", "Chat is turned off");
  const body = ctx.parse(chatValidator.option, ctx.body ?? {}, "body");
  const target = await chatTarget(ctx);
  if (!target) ctx.fail(400, "chat_closed", "Chat is turned off");
  const { site, preview } = target;
  try {
    if (preview) return ctx.json(await preview.option(body));
    const answered = await answerChatOption(await ctx.app.database(), await ctx.app.config(), {
      siteId: site.siteId,
      ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
      ticket: body.ticket,
      optionId: body.optionId,
    });
    await recordChatActivity(activityOf(ctx), cardActivityInputs(answered.messages));
    return ctx.json(answered);
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function sendPublicChat(ctx: RequestContext) {
  if (await skipVisitor(ctx)) ctx.fail(400, "chat_closed", "Chat is turned off");
  const body = ctx.parse(chatValidator.message, ctx.body ?? {}, "body");
  const target = await chatTarget(ctx);
  if (!target) ctx.fail(400, "chat_closed", "Chat is turned off");
  const { site, preview } = target;
  try {
    const database = await ctx.app.database();
    const ai = await ctx.app.ai();
    const config = await ctx.app.config();
    const reply = preview ? await preview.reply(ai, body, ctx.signal) : await publicReply();
    async function publicReply() {
      const started = await beginChatMessage(database, {
        siteId: site.siteId,
        ticket: body.ticket,
        content: body.content,
        ...(body.locale ? { locale: body.locale } : {}),
        ...(body.path ? { path: body.path } : {}),
        mode: ctx.app.platform.mode,
      });
      return streamChatReply(database, ai, {
        siteId: site.siteId,
        ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
        conversationId: started.conversationId,
        turnId: started.turnId,
        seq: started.seq,
        locale: started.locale,
        config,
        diagnostics: ctx.app.platform.mode === "development",
        placeChanged: started.placeChanged,
        signal: ctx.signal,
      });
    }
    const encoder = new TextEncoder();
    return ctx.stream(new ReadableStream({
      async start(controller) {
        let failed = false;
        try {
          for await (const event of reply) {
            if (!preview && event.event === "card") {
              await recordChatActivity(activityOf(ctx), [{
                event: "card",
                messageId: event.card.id,
                messageType: event.card.type,
                ...(body.path ? { path: body.path } : {}),
                ...(body.locale ? { locale: body.locale } : {}),
              }]);
            }
            if (!preview && event.event === "error") {
              failed = true;
              await recordChatActivity(activityOf(ctx), [{
                event: "failure",
                ...(body.path ? { path: body.path } : {}),
                ...(body.locale ? { locale: body.locale } : {}),
              }]);
            }
            controller.enqueue(encoder.encode(encodeEvent(event)));
          }
        } catch (error) {
          const message = error instanceof ChatError ? error.message : "The assistant is unavailable";
          if (!preview && !failed) {
            await recordChatActivity(activityOf(ctx), [{
              event: "failure",
              ...(body.path ? { path: body.path } : {}),
              ...(body.locale ? { locale: body.locale } : {}),
            }]);
          }
          controller.enqueue(encoder.encode(encodeEvent({ event: "error", message })));
        } finally {
          controller.close();
        }
      },
    }), "text/event-stream");
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function submitPublicChatForm(ctx: RequestContext) {
  if (await skipVisitor(ctx)) ctx.fail(400, "chat_closed", "Chat is turned off");
  const body = ctx.parse(chatValidator.submission, ctx.body ?? {}, "body");
  const target = await chatTarget(ctx);
  if (!target) ctx.fail(400, "chat_closed", "Chat is turned off");
  const { site, preview } = target;
  try {
    if (preview) return ctx.json(await preview.submit("form", { ...body, value: body.values }));
    const submitted = await submitChatCard(await ctx.app.database(), {
      siteId: site.siteId,
      ticket: body.ticket,
      id: body.id,
      ...(body.recordId ? { recordId: body.recordId } : {}),
      path: body.path,
      locale: body.locale,
      values: body.values,
    }, {
      config: () => ctx.app.config(),
      email: () => ctx.app.email(),
    });
    await recordChatActivity(activityOf(ctx), [{ event: "submission", messageId: body.id, messageType: "form" }]);
    return ctx.json(submitted);
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function choosePublicChat(ctx: RequestContext) {
  if (await skipVisitor(ctx)) ctx.fail(400, "chat_closed", "Chat is turned off");
  const body = ctx.parse(chatValidator.choice, ctx.body ?? {}, "body");
  const target = await chatTarget(ctx);
  if (!target) ctx.fail(400, "chat_closed", "Chat is turned off");
  const { site, preview } = target;
  try {
    if (preview) return ctx.json(await preview.submit("choice", { ...body, value: body.values ?? body.value }));
    const chosen = await chooseChatCard(await ctx.app.database(), {
      siteId: site.siteId,
      ticket: body.ticket,
      id: body.id,
      ...(body.recordId ? { recordId: body.recordId } : {}),
      path: body.path,
      locale: body.locale,
      ...(body.value !== undefined ? { value: body.value } : {}),
      ...(body.values !== undefined ? { values: body.values } : {}),
    });
    await recordChatActivity(activityOf(ctx), [{ event: "submission", messageId: body.id, messageType: "choice" }]);
    return ctx.json(chosen);
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatActivity(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.activity, ctx.query, "query");
  if (query.from > query.to) ctx.fail(400, "chat_activity", "Invalid date range");
  if (localDaySpan(query.from, query.to) > analyticsMaxRangeDays) ctx.fail(400, "chat_activity", "Date range is too long");
  try {
    await assertChatSite(await ctx.app.database(), query.siteId);
    return ctx.json(await readChatActivity(await ctx.app.database(), await ctx.app.telemetry(), { from: query.from, to: query.to }));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatSettingsRoute(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.site, ctx.query, "query");
  try {
    await assertChatSite(await ctx.app.database(), query.siteId);
    return ctx.json(await readAdminChatSettings(await ctx.app.config(), query.siteId, await ctx.app.ai()));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function updateAdminChatSettings(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.settingsWrite, ctx.body ?? {}, "body");
  try {
    await assertChatSite(await ctx.app.database(), body.siteId);
    const saved = await writeAdminChatSettings(await ctx.app.config(), body.siteId, {
      ...(body.greetings !== undefined ? { greetings: body.greetings } : {}),
      ...(body.options !== undefined ? { options: body.options } : {}),
      ...(body.formEmail !== undefined ? { formEmail: body.formEmail } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
      ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
      ...(body.provider !== undefined ? { provider: body.provider } : {}),
      ...(body.modelId !== undefined ? { modelId: body.modelId } : {}),
      ...(body.tools !== undefined ? { tools: body.tools } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.maxSteps !== undefined ? { maxSteps: body.maxSteps } : {}),
    }, await ctx.app.ai());
    return ctx.json(saved);
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatMessages(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.messages, ctx.query, "query");
  try {
    const page = await listChatMessages(await ctx.app.database(), query.siteId ?? "", {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      keyword: query.keyword,
      kind: query.kind,
      type: query.type,
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function resolveAdminChatMessages(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.messageResolve, ctx.body ?? {}, "body");
  try {
    return ctx.json(await resolveChatMessages(await ctx.app.database(), body.siteId ?? "", body.ids, body.kind));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatMessagePreview(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.messagePreview, ctx.query, "query");
  try {
    return ctx.json(await previewChatMessage(await ctx.app.database(), query.siteId ?? "", query.id, ctx.app.configuration.publicStorageBase));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function writeAdminChatMessage(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.messageWrite, ctx.body ?? {}, "body");
  try {
    return ctx.json(await saveChatMessage(await ctx.app.database(), body));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function deleteAdminChatMessage(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.messageDelete, ctx.body ?? {}, "body");
  try {
    return ctx.json(await deleteChatMessage(await ctx.app.database(), body.siteId, body.id));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatConversations(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.conversations, ctx.query, "query");
  try {
    const page = await listChatConversations(await ctx.app.database(), query.siteId ?? "", {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      path: query.path,
      locale: query.locale,
      keyword: query.keyword,
      mark: query.mark,
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatConversation(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.conversation, ctx.query, "query");
  try {
    return ctx.json(await readChatConversation(await ctx.app.database(), query.siteId, query.conversationId, ctx.app.configuration.publicStorageBase));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function markAdminChatConversation(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.conversationMark, ctx.body ?? {}, "body");
  try {
    return ctx.json(await markChatConversation(await ctx.app.database(), body.siteId ?? "", body.id, body.mark));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function deleteAdminChatConversation(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.conversationDelete, ctx.body ?? {}, "body");
  try {
    return ctx.json(await deleteChatConversation(await ctx.app.database(), body.siteId ?? "", body.id));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function markAdminChatSubmission(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.submissionMark, ctx.body ?? {}, "body");
  try {
    return ctx.json(await markChatSubmission(await ctx.app.database(), body.siteId ?? "", body.id, body.mark));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function deleteAdminChatSubmission(ctx: RequestContext) {
  const body = ctx.parse(chatValidator.submissionDelete, ctx.body ?? {}, "body");
  try {
    return ctx.json(await deleteChatSubmission(await ctx.app.database(), body.siteId ?? "", body.id));
  } catch (error) {
    failChat(ctx, error);
  }
}

export async function readAdminChatSubmissions(ctx: RequestContext) {
  const query = ctx.parse(chatValidator.submissions, ctx.query, "query");
  try {
    const page = await listChatSubmissions(await ctx.app.database(), query.siteId ?? "", {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      messageId: query.messageId,
      kind: query.kind,
      keyword: query.keyword,
      mark: query.mark,
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failChat(ctx, error);
  }
}

function activityOf(ctx: RequestContext): ChatActivitySource {
  return {
    database: () => ctx.app.database(),
    telemetry: () => ctx.app.telemetry(),
  };
}

function encodeEvent(event: ChatVisitorEvent) {
  const { event: name, ...data } = event;
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function visitorSite(ctx: RequestContext) {
  const requested = normalizeHost(ctx.headers.get("host"));
  const site = await resolveRequestSite(await ctx.app.database(), await ctx.app.cache(), {
    mode: ctx.app.platform.mode,
    ...(requested ? { host: requested } : {}),
  });
  if (!site) return undefined;
  return { siteId: site.siteId, host: site.host };
}

async function chatTarget(ctx: RequestContext) {
  const ticket = ctx.headers.get("x-chat-preview-ticket");
  if (ticket === null) {
    const site = await visitorSite(ctx);
    return site ? { site, preview: undefined } : undefined;
  }
  ctx.header("cache-control", "private, no-store");
  if (ticket.length < 36 || ticket.length > 128) ctx.fail(403, "chat_preview", "Preview ticket is invalid");
  const [database, cache] = await Promise.all([ctx.app.database(), ctx.app.cache()]);
  const record = await readPreviewTicket(cache, ticket, { renew: false });
  const editor = record ? undefined : await verifyEditorTicket(cache, ctx.app.secrets.themeKey, {
    ticket,
    permission: "preview",
    webOrigin: ctx.headers.get("origin") ?? "",
  });
  if (!record && !editor?.valid) ctx.fail(403, "chat_preview", "Preview ticket is invalid");
  const site = await visitorSite(ctx) ?? await resolveRequestSite(database, cache, { mode: "development" });
  if (!site || (record && record.siteId !== site.siteId)) ctx.fail(403, "chat_preview", "Preview ticket is invalid");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ticket));
  const scope = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    site,
    preview: previewChat({
      database,
      config: await ctx.app.config(),
      scope,
      siteId: site.siteId,
      publicStorageBase: ctx.app.configuration.publicStorageBase,
      diagnostics: ctx.app.platform.mode === "development",
    }),
  };
}

async function skipVisitor(ctx: RequestContext) {
  if (ctx.headers.get("x-sitenera-preview") === "1") return true;
  return (await ctx.app.bot()).resolve(ctx).isBot;
}

function normalizeHost(value: string | null) {
  const host = value?.trim().toLowerCase().replace(/\.$/, "").replace(/:\d+$/, "") ?? "";
  return host || undefined;
}

function failChat(ctx: RequestContext, error: unknown): never {
  if (error instanceof ChatError) ctx.fail(error.status, error.code, error.message);
  if (error instanceof AIError) ctx.fail(503, "chat_unavailable", "The assistant is unavailable");
  throw error;
}
