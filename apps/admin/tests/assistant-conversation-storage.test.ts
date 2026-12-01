import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyAssistantConversationChange, assistantConversationKey, compactAssistantConversationChanges,
  emptyAssistantConversation, matchesSavedAssistantMessage,
  readAssistantConversation, updateAssistantConversation, type AssistantConversation,
} from "../src/features/admin/assistant/assistant-conversation-storage.ts";
import { assistantMessageLimit, prepareAssistantHistory } from "../src/features/admin/assistant/assistant-history.ts";

const turn = (turnId: string, content = "Answer") => ({
  type: "append" as const,
  generation: emptyAssistantConversation.generation,
  user: { role: "user" as const, turnId, content: "Question" },
  reply: { role: "assistant" as const, turnId, content },
});

test("in-memory history keeps the latest complete turns and rejects stale replies after a reset", () => {
  let current: AssistantConversation = emptyAssistantConversation;
  for (let index = 0; index < 25; index++) {
    current = applyAssistantConversationChange(current, turn(String(index)));
  }
  assert.equal(current.messages.length, 40);
  assert.equal(current.messages[0]?.turnId, "5");
  assert.equal(current.messages.at(-1)?.turnId, "24");

  const retried = applyAssistantConversationChange(current, { type: "replace", generation: current.generation, reply: turn("10", "Retried").reply });
  assert.equal(retried.messages.find(({ role, turnId }) => role === "assistant" && turnId === "10")?.content, "Retried");
  assert.equal(applyAssistantConversationChange(retried, turn("24")), retried);

  const reset = applyAssistantConversationChange(current, { type: "reset", generation: "new-chat" });
  assert.deepEqual(applyAssistantConversationChange(reset, turn("old-in-flight")), { generation: "new-chat", messages: [] });
});

test("history size eviction drops whole older turns and keeps an oversized latest reply in memory", () => {
  const first = applyAssistantConversationChange(emptyAssistantConversation, turn("first", "a".repeat(600_000)));
  const second = applyAssistantConversationChange(first, turn("second", "b".repeat(600_000)));
  assert.deepEqual(second.messages.map(({ turnId }) => turnId), ["second", "second"]);
  const oversized = applyAssistantConversationChange(second, turn("oversized", "c".repeat(1_100_000)));
  assert.deepEqual(oversized.messages.map(({ turnId }) => turnId), ["oversized", "oversized"]);
});

test("a saved reply with unchanged text can still have updated response activity", () => {
  const saved = { ...turn("same-reply").reply, tools: [{ name: "context", status: "finished" as const, browserTool: true as const }] };
  const live = { ...saved, tools: [{ ...saved.tools[0]!, browserCallId: "local-evidence" }] };
  assert.equal(matchesSavedAssistantMessage(live, saved), true);
  assert.equal(matchesSavedAssistantMessage(live, { ...saved, tools: [{ name: "context", status: "finished" }] }), false);
  assert.equal(matchesSavedAssistantMessage(live, { ...saved, tools: [{ name: "context", status: "unavailable" }] }), false);
});

test("request history uses valid complete turns within the Service text and role limits", () => {
  const earlier = turn("earlier", " ".repeat(assistantMessageLimit) + "Earlier evidence");
  const blank = turn("blank", " \n ");
  const oversized = turn("long", "X".repeat(assistantMessageLimit + 500));
  const interrupted = turn("interrupted", "");
  const history = prepareAssistantHistory([
    earlier.user, earlier.reply,
    blank.user, blank.reply,
    oversized.user, oversized.reply,
    interrupted.user, { ...interrupted.reply, interrupted: "Stopped" },
  ]);
  assert.deepEqual(history.map(({ role }) => role), ["user", "assistant", "user", "assistant", "user", "assistant"]);
  assert.equal(history[1]?.content, "Earlier evidence");
  assert.equal(history[3]?.content.length, assistantMessageLimit);
  assert.match(history[3]!.content, /Earlier assistant reply shortened for chat history/);
  assert.match(history[5]!.content, /interrupted after a page action started/);
  const many = Array.from({ length: 10 }, (_, i) => turn(String(i), `Answer ${i}`)).flatMap(({ user, reply }) => [user, reply]);
  const recent = prepareAssistantHistory([...many, blank.user, blank.reply]);
  assert.equal(recent.length, 16);
  assert.equal(recent[1]?.content, "Answer 2");
  assert.equal(recent.at(-1)?.content, "Answer 9");
});

test("compacts unsaved writes to retained turns and replays the latest version of an unsaved reply", () => {
  const pending = Array.from({ length: 25 }, (_, index) => turn(String(index)));
  const replacement = { type: "replace" as const, generation: "initial", reply: turn("24", "Retried").reply };
  const changes = [...pending, replacement];
  const current = changes.reduce(applyAssistantConversationChange, emptyAssistantConversation);
  const compacted = compactAssistantConversationChanges(changes, current);
  assert.equal(compacted.length, 20);
  assert.deepEqual(compacted[0], turn("5"));
  assert.deepEqual(compacted.at(-1), turn("24", "Retried"));
  assert.deepEqual(compacted.reduce(applyAssistantConversationChange, emptyAssistantConversation), current);
});

test("a replayed reset cannot clear replies saved afterward or overwrite a newer conversation", () => {
  const reset = { type: "reset" as const, generation: "cleared", previousGeneration: "initial" };
  const cleared = applyAssistantConversationChange(emptyAssistantConversation, reset);
  assert.equal(cleared.generation, "cleared");
  const after = applyAssistantConversationChange(cleared, { ...turn("after-reset"), generation: cleared.generation });
  assert.equal(applyAssistantConversationChange(after, reset), after);
  const newer = { ...after, generation: "newer-in-another-tab" };
  assert.equal(applyAssistantConversationChange(newer, reset), newer);
});

test("canceling a database open closes a late connection before it can write history", { timeout: 1_000 }, async (context) => {
  const indexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const close = context.mock.fn();
  const transaction = context.mock.fn();
  const request = { onsuccess: undefined as (() => void) | undefined, result: { close, transaction } };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => request } });
  context.after(() => {
    if (indexedDB) Object.defineProperty(globalThis, "indexedDB", indexedDB);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  const controller = new AbortController();
  const write = updateAssistantConversation("cache", turn("late"), controller.signal);
  controller.abort();
  assert.equal(await write, undefined);
  request.onsuccess?.();
  assert.equal(close.mock.callCount(), 1);
  assert.equal(transaction.mock.callCount(), 0);
});

test("unavailable IndexedDB leaves legacy history intact and never writes backup history to localStorage", async (context) => {
  const key = assistantConversationKey("http://localhost:3000", "account", false);
  let legacy = JSON.stringify([
    { role: "user", content: "Earlier question", context: "private-context" },
    { role: "assistant", content: "Earlier answer", tools: [{ name: "context", status: "finished", browserCallId: "private-tool" }] },
  ]);
  const localStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (item: string) => item === key ? legacy : null,
    setItem: () => assert.fail("history must not write to localStorage"),
    removeItem: () => assert.fail("legacy history must survive an unsuccessful migration"),
  } });
  context.after(() => {
    if (localStorage) Object.defineProperty(globalThis, "localStorage", localStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const indexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: undefined });
  context.after(() => {
    if (indexedDB) Object.defineProperty(globalThis, "indexedDB", indexedDB);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });
  const sessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const session = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (item: string) => session.get(item) ?? null,
  } });
  context.after(() => {
    if (sessionStorage) Object.defineProperty(globalThis, "sessionStorage", sessionStorage);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });

  assert.deepEqual(await readAssistantConversation(key), {
    persistent: false,
    conversation: {
      generation: "initial",
      messages: [
        { role: "user", turnId: "previous-0", content: "Earlier question" },
        { role: "assistant", turnId: "previous-0", content: "Earlier answer", tools: [{ name: "context", status: "finished" }] },
      ],
    },
  });
  assert.deepEqual(await readAssistantConversation(assistantConversationKey("http://localhost:3000", "other-account", false)), {
    persistent: false, conversation: emptyAssistantConversation,
  });
  assert.equal(await updateAssistantConversation(key, turn("memory-only")), undefined);

  legacy = JSON.stringify([
    { role: "user", content: "First question" },
    { role: "assistant", content: "First answer", tools: [{ name: "valid", status: "finished" }, { name: "future", status: "unknown" }] },
    { role: "user", content: "Broken question" },
    { role: "assistant", content: null },
    { role: "user", content: "Latest question" },
    { role: "assistant", content: "Latest answer" },
  ]);
  const recovered = (await readAssistantConversation(key)).conversation;
  assert.deepEqual(recovered.messages.map(({ content }) => content), ["First question", "First answer", "Latest question", "Latest answer"]);
  assert.deepEqual(recovered.messages[1]?.tools, [{ name: "valid", status: "finished" }]);

  const generation = "5663f599-2624-463c-8f00-5e78200ac9d6";
  session.set(`${key}:generation`, generation);
  assert.deepEqual(await readAssistantConversation(key), {
    persistent: false, conversation: { generation, messages: [] },
  });
  assert.deepEqual(await readAssistantConversation(assistantConversationKey("http://localhost:3000", "other-account", false)), {
    persistent: false, conversation: emptyAssistantConversation,
  });
});
