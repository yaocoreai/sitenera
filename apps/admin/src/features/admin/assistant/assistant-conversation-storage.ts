import { z } from "zod";
import type { AssistantMessage } from "@admin/api/modules/ai";
import { operationOutcomes } from "../../../common/agent/operations.ts";
import { pageActionEffects } from "../../../common/agent/runtime.ts";
import { assistantGuideIssues, type AssistantToolActivity } from "./assistant-tool-activity.ts";

const messageLimit = 40;
const legacyStorageLimit = 512 * 1024;
const storageLimit = 1024 * 1024;
const databaseName = "sitenera-admin-assistant";
const storeName = "conversations";
const channelName = "sitenera-admin-assistant-history";
const sessionGenerationLimit = 128;
const storageTimeoutMs = 3_000;

const outcome = z.enum(["finished", "unavailable", "page_changed", "awaiting_confirmation", "invalid_args", "failed"]);
const activity = z.object({
  name: z.string(),
  status: z.union([outcome, z.literal("running")]),
  browserStatus: outcome.optional(),
  deliveryUnconfirmed: z.literal(true).optional(),
  browserTool: z.literal(true).optional(),
  action: z.string().optional(),
  pageEffect: z.enum(pageActionEffects).optional(),
  guideIssue: z.enum(assistantGuideIssues).optional(),
  operationOutcome: z.enum(operationOutcomes).optional(),
  draftApplied: z.literal(true).optional(),
});
const activities = z.array(activity).optional();
const message = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  tools: activities,
  interrupted: z.string().optional(),
  incomplete: z.boolean().optional(),
});
const storedMessage = message.extend({ turnId: z.string().min(1) });
const cachedMessage = storedMessage.extend({ turnId: z.string().min(1).optional(), tools: z.unknown().optional() });
const cachedConversation = z.object({ generation: z.string().min(1), messages: z.array(z.unknown()) });
const savedConversation = z.object({
  generation: z.string().min(1),
  messages: z.array(storedMessage).max(messageLimit),
});
const pendingReset = z.object({ type: z.literal("reset"), generation: z.string().uuid(), previousGeneration: z.string().min(1) });

export type StoredConversationMessage = AssistantMessage & {
  turnId: string;
  tools?: readonly AssistantToolActivity[];
  interrupted?: string;
  incomplete?: boolean;
};

export type AssistantConversation = Readonly<{
  generation: string;
  messages: readonly StoredConversationMessage[];
}>;

export type AssistantConversationChange<T extends StoredConversationMessage = StoredConversationMessage> =
  | { type: "reset"; generation: string; previousGeneration?: string }
  | { type: "append"; generation: string; user: T; reply: T }
  | { type: "replace"; generation: string; reply: T };

export const emptyAssistantConversation: AssistantConversation = { generation: "initial", messages: [] };

export function matchesSavedAssistantMessage(live: StoredConversationMessage, saved: StoredConversationMessage) {
  return live.content === saved.content && live.interrupted === saved.interrupted && live.incomplete === saved.incomplete &&
    JSON.stringify(activities.parse(live.tools)) === JSON.stringify(activities.parse(saved.tools));
}

export function assistantConversationKey(serviceOrigin: string, accountId: string, ops: boolean) {
  return `sitenera.admin.assistant.v1:${JSON.stringify([serviceOrigin, accountId, ops])}`;
}

export function readPendingAssistantReset(key: string | undefined) {
  if (!key) return;
  try {
    const result = pendingReset.safeParse(JSON.parse(sessionStorage.getItem(`${key}:pending-reset`) ?? "null"));
    if (result.success) return result.data;
  } catch {}
}

export function rememberAssistantReset(key: string, reset: z.infer<typeof pendingReset>) {
  try { sessionStorage.setItem(`${key}:pending-reset`, JSON.stringify(reset)); } catch {}
}

export function forgetAssistantReset(key: string, generation: string) {
  try {
    if (readPendingAssistantReset(key)?.generation === generation) sessionStorage.removeItem(`${key}:pending-reset`);
  } catch {}
}

function readSessionGeneration(key: string) {
  try {
    const generation = sessionStorage.getItem(`${key}:generation`);
    if (generation && generation.length <= sessionGenerationLimit) return generation;
  } catch {}
}

function rememberSessionGeneration(key: string, generation: string) {
  try {
    if (generation.length <= sessionGenerationLimit) sessionStorage.setItem(`${key}:generation`, generation);
  } catch {}
}

function readLegacyText(key: string) {
  try {
    const text = globalThis.localStorage.getItem(key);
    return text && text.length <= legacyStorageLimit ? text : undefined;
  } catch {
    return undefined;
  }
}

function parseConversation(value: unknown): AssistantConversation | undefined {
  const parsed = cachedConversation.safeParse(value);
  if (!parsed.success) return;
  return recoverConversation(parsed.data.generation, parsed.data.messages);
}

function recoverConversation(generation: string, entries: readonly unknown[], legacy = false): AssistantConversation {
  const messages: StoredConversationMessage[] = [];
  const seen = new Set<string>();
  const envelopeSize = JSON.stringify({ generation, messages: [] }).length - 1;
  let size = envelopeSize;
  const start = Math.max(0, entries.length - messageLimit * 2);
  for (let index = entries.length - 1; index > start && messages.length < messageLimit; index--) {
    const reply = cachedMessage.safeParse(entries[index]);
    if (!reply.success || reply.data.role !== "assistant") continue;
    const user = cachedMessage.safeParse(entries[index - 1]);
    if (!user.success || user.data.role !== "user") continue;
    const turnId = legacy ? `previous-${(index - 1) >> 1}` : user.data.turnId;
    if (!turnId || (!legacy && turnId !== reply.data.turnId) || seen.has(turnId)) continue;
    index--;
    const question = readCachedMessage(user.data, turnId);
    const answer = readCachedMessage(reply.data, turnId);
    const pairSize = JSON.stringify(question).length + JSON.stringify(answer).length + 2;
    if (envelopeSize + pairSize > storageLimit) continue;
    if (size + pairSize > storageLimit) break;
    size += pairSize;
    seen.add(turnId);
    messages.unshift(question, answer);
  }
  return { generation, messages };
}

function readCachedMessage(value: z.infer<typeof cachedMessage>, turnId: string): StoredConversationMessage {
  const { tools: rawTools, ...fields } = value;
  const tools = Array.isArray(rawTools) ? rawTools.flatMap((entry) => {
    const parsed = activity.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }) : undefined;
  return tools ? { ...fields, turnId, tools } : { ...fields, turnId };
}

function parseLegacy(text: string | undefined) {
  if (!text) return;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? recoverConversation(emptyAssistantConversation.generation, value, true) : parseConversation(value);
  } catch {
    return undefined;
  }
}

function openDatabase(signal: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = globalThis.indexedDB.open(databaseName, 1);
    let canceled = false;
    const fail = (error: unknown) => {
      canceled = true;
      signal.removeEventListener("abort", cancel);
      reject(error);
    };
    const cancel = () => fail(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    request.onupgradeneeded = () => {
      if (canceled) request.transaction?.abort();
      else request.result.createObjectStore(storeName);
    };
    request.onblocked = () => fail(new Error("Assistant history database is blocked."));
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      signal.removeEventListener("abort", cancel);
      const database = request.result;
      if (canceled) database.close();
      else resolve(database);
    };
  });
}

async function withConversation(key: string, changes: readonly AssistantConversationChange[] = [], callerSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(storageTimeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  signal.throwIfAborted();
  const legacyText = readLegacyText(key);
  const legacy = parseLegacy(legacyText);
  const database = await openDatabase(signal);
  try {
    signal.throwIfAborted();
    const transaction = database.transaction(storeName, changes.length || legacy ? "readwrite" : "readonly");
    const abort = () => {
      try { transaction.abort(); } catch {}
    };
    let cancel: (() => void) | undefined;
    try {
      const saved = await new Promise<{ conversation: AssistantConversation; changed: boolean }>((resolve, reject) => {
        cancel = () => {
          abort();
          reject(signal.reason);
        };
        signal.addEventListener("abort", cancel, { once: true });
        const store = transaction.objectStore(storeName);
        let next = emptyAssistantConversation;
        let changed = false;
        transaction.oncomplete = () => resolve({ conversation: next, changed });
        transaction.onabort = () => reject(transaction.error ?? signal.reason ?? new Error("Assistant history transaction aborted."));
        const request = store.get(key);
        request.onsuccess = () => {
          try {
            const stored = parseConversation(request.result);
            const current = stored ?? legacy ?? emptyAssistantConversation;
            const updated = changes.reduce(applyAssistantConversationChange<StoredConversationMessage>, current);
            next = updated;
            if (updated === current && (stored || !legacy)) return;
            const data = savedConversation.parse(updated);
            if (JSON.stringify(data).length > storageLimit) throw new Error("Assistant history exceeds its storage budget.");
            next = data;
            store.put(data, key);
            changed = true;
          } catch (error) {
            reject(error);
            abort();
          }
        };
      });
      if (legacy) {
        try {
          if (globalThis.localStorage.getItem(key) === legacyText) globalThis.localStorage.removeItem(key);
        } catch {}
      }
      return saved;
    } finally {
      if (cancel) signal.removeEventListener("abort", cancel);
    }
  } finally {
    database.close();
  }
}

export async function readAssistantConversation(key: string) {
  try {
    const { conversation } = await withConversation(key);
    rememberSessionGeneration(key, conversation.generation);
    return { conversation, persistent: true };
  } catch {
    const generation = readSessionGeneration(key);
    const legacy = parseLegacy(readLegacyText(key));
    const conversation = legacy && (!generation || legacy.generation === generation)
      ? legacy
      : generation ? { ...emptyAssistantConversation, generation } : emptyAssistantConversation;
    return { conversation, persistent: false };
  }
}

function boundedMessages<T extends StoredConversationMessage>(messages: readonly T[], generation: string): readonly T[] {
  const recent = messages.slice(-messageLimit);
  let size = JSON.stringify({ generation, messages: [] }).length - 1;
  for (let index = recent.length - 2; index >= 0; index -= 2) {
    size += JSON.stringify(storedMessage.parse(recent[index])).length
      + JSON.stringify(storedMessage.parse(recent[index + 1])).length + 2;
    if (size > storageLimit) return recent.slice(Math.min(index + 2, recent.length - 2));
  }
  return recent;
}

export function applyAssistantConversationChange<T extends StoredConversationMessage>(
  current: { generation: string; messages: readonly T[] },
  change: AssistantConversationChange<T>,
): Readonly<{ generation: string; messages: readonly T[] }> {
  if (change.type === "reset") {
    return current.generation === change.generation ||
      (change.previousGeneration !== undefined && change.previousGeneration !== current.generation)
      ? current : { generation: change.generation, messages: [] };
  }
  if (current.generation !== change.generation) return current;
  const index = current.messages.findIndex(({ role, turnId }) => role === "assistant" && turnId === change.reply.turnId);
  if (change.type === "append") {
    return index < 0 ? { ...current, messages: boundedMessages([...current.messages, change.user, change.reply], current.generation) } : current;
  }
  return index < 0 ? current : { ...current, messages: boundedMessages(current.messages.with(index, change.reply), current.generation) };
}

export function compactAssistantConversationChanges<T extends StoredConversationMessage>(
  changes: readonly AssistantConversationChange<T>[],
  current: { generation: string; messages: readonly T[] },
): AssistantConversationChange<T>[] {
  const { generation, messages } = current;
  const reset = changes.findLast((change) => change.type === "reset" && change.generation === generation);
  const inserts = new Set<string>();
  const replacements = new Set<string>();
  for (const change of changes) {
    if (change.type === "reset" || change.generation !== generation) continue;
    (change.type === "append" ? inserts : replacements).add(change.reply.turnId);
  }
  const pending: AssistantConversationChange<T>[] = reset ? [reset] : [];
  for (let index = 0; index < messages.length; index += 2) {
    const user = messages[index]!;
    const reply = messages[index + 1]!;
    if (inserts.has(reply.turnId)) pending.push({ type: "append", generation, user, reply });
    else if (replacements.has(reply.turnId)) pending.push({ type: "replace", generation, reply });
  }
  return pending;
}

function historyChannel() {
  try {
    return new BroadcastChannel(channelName);
  } catch {
    return undefined;
  }
}

export function subscribeAssistantConversation(key: string, refresh: () => void, resume: () => void) {
  const channel = historyChannel();
  channel?.addEventListener("message", (event) => {
    if (event.data === key) refresh();
  });
  const onVisibility = () => { if (document.visibilityState === "visible") resume(); };
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    channel?.close();
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export async function updateAssistantConversation(key: string, change: AssistantConversationChange | readonly AssistantConversationChange[], signal?: AbortSignal) {
  try {
    const { conversation, changed } = await withConversation(key, "type" in change ? [change] : change, signal);
    rememberSessionGeneration(key, conversation.generation);
    if (changed) {
      const channel = historyChannel();
      try { channel?.postMessage(key); } catch {}
      channel?.close();
    }
    return conversation;
  } catch {
    return undefined;
  }
}
