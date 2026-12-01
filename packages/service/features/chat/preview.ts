import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { AI, AITextMessage } from "../../common/ai/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import { chatStoredJsonLimit, submissionSearchText, validateSubmission } from "./cards.ts";
import { ChatError } from "./errors.ts";
import { previewParts, renderChatReply, replayMarker, type ChatTranscriptMessage } from "./service.ts";
import { readChatSite } from "./settings.ts";
import { chatLocale, chatPath } from "./transcript.ts";

type PreviewMessage = ChatTranscriptMessage & { hidden?: true };
type PreviewSession = {
  locale: string;
  path: string;
  messages: PreviewMessage[];
};
type LeasedSession = { tokenHash: string; lease: string; state: PreviewSession };

const sessionTtl = 30 * 60_000;
const turnTimeout = 90_000;
const sessionTextLimit = 512 * 1024;
const tokenHash = (ticket: string) => bytesToHex(sha256(new TextEncoder().encode(ticket)));

function encodeSession(state: PreviewSession) {
  const encoder = new TextEncoder();
  const messages = state.messages.slice(-80);
  const metadata = { ...state, messages: [] };
  let bytes = encoder.encode(JSON.stringify(metadata)).byteLength;
  let start = messages.length;
  while (start > 0) {
    bytes += encoder.encode(JSON.stringify(messages[start - 1])).byteLength + 1;
    if (bytes > sessionTextLimit) break;
    start -= 1;
  }
  return JSON.stringify({ ...metadata, messages: messages.slice(start) });
}

export async function removeExpiredChatPreviews(database: Database, now = new Date()) {
  await orm(database).table("chat_preview_sessions").where("expires_at", "<=", now.toISOString()).delete().run();
}

export function previewChat(input: Readonly<{
  database: Database;
  config: Config;
  scope: string;
  siteId: string;
  publicStorageBase?: string;
  diagnostics?: boolean;
}>) {
  const { database, config, scope, siteId, publicStorageBase } = input;
  const sessions = () => orm(database).table("chat_preview_sessions");

  function current(hash: string, now: string) {
    return sessions().where("token_hash", hash).where("scope", scope).where("expires_at", ">", now);
  }

  async function save({ tokenHash: hash, lease, state }: LeasedSession) {
    const now = Date.now();
    const saved = await current(hash, new Date(now).toISOString()).where("lease", lease).update({
      state_json: encodeSession(state),
      expires_at: new Date(now + sessionTtl).toISOString(),
      lease: "",
      leased_until: "",
    }).run();
    if (saved.rowsWritten !== 1) {
      throw new ChatError(409, "chat_busy", "The preview conversation changed during the reply");
    }
  }

  async function lock(ticket: string): Promise<LeasedSession> {
    const hash = tokenHash(ticket);
    const now = Date.now();
    const timestamp = new Date(now).toISOString();
    const lease = crypto.randomUUID();
    const claimed = await current(hash, timestamp).where("leased_until", "<=", timestamp).update({
      lease,
      leased_until: new Date(now + turnTimeout + 30_000).toISOString(),
      expires_at: new Date(now + sessionTtl).toISOString(),
    }).run();
    const row = await current(hash, timestamp).select("state_json", "lease").first<{ state_json: string; lease: string }>();
    if (!row) throw new ChatError(401, "chat_ticket", "Preview conversation has expired");
    if (claimed.rowsWritten !== 1 || row.lease !== lease) {
      throw new ChatError(409, "chat_busy", "A preview reply is already in progress");
    }
    return { tokenHash: hash, lease, state: JSON.parse(row.state_json) as PreviewSession };
  }

  function append(session: PreviewSession, message: Omit<PreviewMessage, "seq" | "createdAt">) {
    const row = { ...message, seq: (session.messages.at(-1)?.seq ?? 0) + 1, createdAt: new Date().toISOString() };
    session.messages.push(row);
    return row;
  }

  return {
    async open(body: { ticket?: string; store?: boolean; greet?: boolean; locale?: string; path?: string }) {
      const settings = await readChatSite(config, siteId);
      const options = settings.options.map(({ id, title }) => ({ id, title }));
      const existing = body.ticket
        ? await current(tokenHash(body.ticket), new Date().toISOString()).select("state_json").first<{ state_json: string }>()
        : undefined;
      if (existing) {
        const state = JSON.parse(existing.state_json) as PreviewSession;
        return { ticket: body.ticket!, messages: state.messages.filter((message) => !message.hidden), options };
      }
      const greetings = body.greet === false ? [] : await previewParts(database, siteId, settings.greetings, publicStorageBase);
      if (!body.store) return { ticket: "", greetings, messages: greetings, options };
      const ticket = crypto.randomUUID() + crypto.randomUUID();
      const session: PreviewSession = {
        locale: chatLocale(body.locale),
        path: chatPath(body.path),
        messages: greetings.map((message) => ({ ...message, id: crypto.randomUUID() })),
      };
      const now = Date.now();
      await removeExpiredChatPreviews(database, new Date(now));
      await sessions().insert({
        token_hash: tokenHash(ticket),
        scope,
        expires_at: new Date(now + sessionTtl).toISOString(),
        state_json: encodeSession(session),
      }).run();
      return { ticket, greetings: session.messages, messages: session.messages, options };
    },

    async option(body: { ticket: string; optionId: string }) {
      const locked = await lock(body.ticket);
      const session = locked.state;
      try {
        const settings = await readChatSite(config, siteId);
        const option = settings.options.find(({ id }) => id === body.optionId);
        if (!option) throw new ChatError(404, "chat_option", "Option was not found");
        const parts = await previewParts(database, siteId, option.reply, publicStorageBase);
        const turnId = crypto.randomUUID();
        const user = append(session, { id: crypto.randomUUID(), turnId, role: "user", kind: "text", text: option.title });
        const replies = parts.map((part) => append(session, { ...part, id: crypto.randomUUID(), turnId }));
        return { messages: replies.length ? [user, ...replies] : [] };
      } finally {
        await save(locked);
      }
    },

    async reply(ai: Pick<AI, "stream">, body: { ticket: string; content: string; path?: string; locale?: string }, signal: AbortSignal) {
      const locked = await lock(body.ticket);
      const session = locked.state;
      return (async function* () {
        let saved = false;
        try {
          const turnId = crypto.randomUUID();
          session.path = body.path ? chatPath(body.path) : session.path;
          session.locale = body.locale ? chatLocale(body.locale) : session.locale;
          append(session, { id: crypto.randomUUID(), turnId, role: "user", kind: "text", text: body.content });
          const history: AITextMessage[] = [];
          for (const row of session.messages) {
            const content = row.card ? await replayMarker(database, siteId, JSON.stringify(row.card)) : row.text;
            if (!content) continue;
            const last = history.at(-1);
            if (last?.role === row.role) history[history.length - 1] = { role: row.role, content: `${last.content}\n${content}`.slice(-8_000) };
            else history.push({ role: row.role, content });
          }
          yield* renderChatReply(database, ai, {
            siteId, turnId, config, history, publicStorageBase,
            context: { siteId, locale: session.locale, preview: true, previewPath: session.path },
            recordUsage: false,
            diagnostics: input.diagnostics,
            signal: AbortSignal.any([signal, AbortSignal.timeout(turnTimeout)]),
            append(message) {
              append(session, { ...message, role: "assistant", turnId });
            },
            async finish() {
              await save(locked);
              saved = true;
            },
          });
        } finally {
          if (!saved) await save(locked);
        }
      })();
    },

    async submit(kind: "choice" | "form", body: { ticket: string; id: string; recordId?: string; value: unknown }) {
      const locked = await lock(body.ticket);
      const session = locked.state;
      try {
        const index = session.messages.findLastIndex((row) => row.card?.id === body.id && (!body.recordId || row.id === body.recordId));
        const row = session.messages[index];
        const card = row?.card;
        if (!row || !card || card.type !== kind) throw new ChatError(404, "chat_message", "Message was not found");
        if (card.closed || session.messages.some((later, position) => position > index && later.turnId !== row.turnId)) {
          throw new ChatError(409, "chat_submission", "This message is already closed");
        }
        const answer = validateSubmission(card, body.value);
        if (!answer || JSON.stringify(answer).length > chatStoredJsonLimit) {
          throw new ChatError(400, "chat_submission", "The answer is invalid");
        }
        append(session, { id: crypto.randomUUID(), turnId: row.turnId, role: "user", kind: "text", text: submissionSearchText(answer), hidden: true });
        if (card.type === "form" && answer.kind === "form") {
          session.messages[index] = { ...row, card: { ...card, closed: true, submitted: true, answers: answer.fields } };
          return { message: append(session, { id: crypto.randomUUID(), turnId: row.turnId, role: "assistant", kind: "text", text: "Received." }) };
        }
        if (card.type === "choice" && answer.kind === "choice") {
          const selected = "labels" in answer ? answer.labels : answer.value;
          session.messages[index] = { ...row, card: { ...card, closed: true, selected } };
          return "labels" in answer ? { recorded: true, labels: selected } : { recorded: true, value: selected };
        }
      } finally {
        await save(locked);
      }
    },
  };
}
