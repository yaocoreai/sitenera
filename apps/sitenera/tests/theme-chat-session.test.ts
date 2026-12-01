import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { useChatSession } from "@platform/theme/chat/contract.ts";
import { chatBrowserSessionLifetime } from "@platform/theme/chat/browser-session.ts";

test("the browser resumes Chat, submits cards from the current page, and restarts with greetings at expiry", async (t) => {
  const dom = new JSDOM("<div id='chat'></div>", { url: "https://chat.example/test", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const now = Date.now();
  let time = now;
  t.mock.method(Date, "now", () => time);
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, location: dom.window.location, IS_REACT_ACT_ENVIRONMENT: true })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  const key = "sitenera.chat.session";
  const storage = dom.window.sessionStorage;
  const requests: { ticket?: string; store?: boolean }[] = [];
  const optionTickets: string[] = [];
  const cardRequests: { endpoint: string; ticket: string; path?: string; locale?: string }[] = [];
  let created = 0;
  let holdOption = false;
  let releaseOption!: () => void;
  const greeting = { role: "assistant", kind: "text", text: "New welcome" };
  const option = { id: "help", title: "Help" };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/option")) {
      optionTickets.push(body.ticket);
      if (holdOption) await new Promise<void>((resolve) => { releaseOption = resolve; });
      return Response.json({ data: { messages: [] } });
    }
    if (url.endsWith("/choice") || url.endsWith("/submission")) {
      cardRequests.push({ endpoint: url, ticket: body.ticket, path: body.path, locale: body.locale });
      return Response.json({ data: {} });
    }
    assert.ok(url.endsWith("/ticket"));
    requests.push(body);
    const ticket = body.ticket ?? (body.store ? `new-ticket-${++created}` : "");
    const messages = body.ticket ? [{ ...greeting, text: "Old transcript" }] : [greeting];
    return Response.json({ data: { ticket, messages, options: [option] } });
  });

  let chat!: ReturnType<typeof useChatSession>;
  function Harness({ preview = false }: { preview?: boolean }) {
    const session = useChatSession({ locale: "ja-jp", preview, ...(preview ? { previewPath: "/test" } : {}) });
    useLayoutEffect(() => { chat = session; });
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("chat")!);
  try {
    storage.setItem("sitenera.chat.ticket", "old-format-ticket");
    storage.setItem("sitenera.chat.welcomeSeen", "1");
    const deadline = now + chatBrowserSessionLifetime;
    const saved = JSON.stringify({ ticket: "old-ticket", welcomeSeen: true, expiresAt: deadline });
    storage.setItem(key, saved);
    await act(async () => root.render(createElement(Harness, { key: "preview", preview: true })));
    assert.equal(requests.at(-1)?.ticket, undefined);
    assert.equal(chat.welcomeSeen, false);
    assert.equal(storage.getItem(key), saved);
    assert.equal(storage.getItem("sitenera.chat.ticket"), "old-format-ticket");

    await act(async () => root.render(createElement(Harness, { key: "visitor" })));
    assert.equal(requests.at(-1)?.ticket, "old-ticket");
    assert.equal(chat.welcomeSeen, true);
    assert.equal(storage.getItem(key), saved);
    assert.equal(storage.getItem("sitenera.chat.ticket"), null);
    assert.equal(storage.getItem("sitenera.chat.welcomeSeen"), null);

    time = deadline;
    await act(async () => dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange")));
    assert.equal(requests.at(-1)?.ticket, undefined);
    assert.equal(chat.ticket, "");
    assert.equal(chat.welcomeSeen, false);
    assert.deepEqual(chat.messages.map((message) => message.kind === "text" && message.text), ["New welcome"]);
    assert.equal(storage.getItem(key), null);

    await act(async () => chat.markWelcomeSeen(false));
    assert.equal(chat.welcomeSeen, false);
    assert.deepEqual(JSON.parse(storage.getItem(key)!), { ticket: "", welcomeSeen: true, expiresAt: time + chatBrowserSessionLifetime });
    await act(async () => chat.chooseOption(option));
    assert.equal(chat.ticket, "new-ticket-1");
    assert.deepEqual(JSON.parse(storage.getItem(key)!), { ticket: "new-ticket-1", welcomeSeen: true, expiresAt: time + chatBrowserSessionLifetime });

    time += chatBrowserSessionLifetime;
    await act(async () => chat.chooseOption(option));
    assert.deepEqual(optionTickets, ["new-ticket-1", "new-ticket-2"]);
    assert.equal(chat.ticket, "new-ticket-2");

    time += chatBrowserSessionLifetime;
    await act(async () => chat.chooseCard({ id: "old-choice", type: "choice", text: "An old question", options: [{ label: "Yes" }] }, "Yes", "old-record"));
    assert.deepEqual(cardRequests, []);
    assert.equal(chat.ticket, "");
    assert.equal(chat.error, "");

    await act(async () => chat.chooseOption(option));
    assert.equal(chat.ticket, "new-ticket-3");
    time += chatBrowserSessionLifetime;
    await act(async () => chat.setOpen(true));
    assert.equal(chat.ticket, "");
    assert.deepEqual(chat.messages.map((message) => message.kind === "text" && message.text), ["New welcome"]);

    await act(async () => chat.chooseOption(option));
    assert.equal(chat.ticket, "new-ticket-4");
    await act(async () => chat.setOpen(false));
    time += chatBrowserSessionLifetime;
    await act(async () => {
      chat.setOpen(true);
      await chat.chooseOption(option);
    });
    assert.equal(optionTickets.at(-1), "new-ticket-5");

    dom.window.history.pushState({}, "", "/ja-jp/contact?from=chat#form");
    await act(async () => chat.submitCard({ id: "contact", type: "form", text: "Contact", fields: [] }, {}));
    dom.window.history.pushState({}, "", "/ja-jp/products");
    await act(async () => chat.chooseCard({ id: "product", type: "choice", text: "Product", options: [{ label: "Yes" }] }, "Yes"));
    assert.deepEqual(cardRequests, [
      { endpoint: "/_/public/chat/submission", ticket: "new-ticket-5", path: "/ja-jp/contact", locale: "ja-jp" },
      { endpoint: "/_/public/chat/choice", ticket: "new-ticket-5", path: "/ja-jp/products", locale: "ja-jp" },
    ]);

    holdOption = true;
    let replying!: Promise<void>;
    await act(async () => { replying = chat.chooseOption(option); });
    assert.equal(chat.pending, true);
    time += chatBrowserSessionLifetime;
    await act(async () => dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange")));
    assert.equal(chat.ticket, "new-ticket-5");
    await act(async () => { releaseOption(); await replying; });
    await act(async () => dom.window.dispatchEvent(new dom.window.Event("pageshow")));
    assert.equal(chat.ticket, "");
    assert.equal(chat.pending, false);
    holdOption = false;

    await act(async () => chat.chooseOption(option));
    time += chatBrowserSessionLifetime + 1;
    await act(async () => root.render(createElement(Harness, { key: "returning" })));
    assert.equal(requests.at(-1)?.ticket, undefined);
    assert.equal(chat.welcomeSeen, false);
    assert.equal(storage.getItem(key), null);
  } finally {
    await act(async () => root.unmount());
  }
});

for (const preview of [true, false]) {
  test(`a batched reply stays together and reports a broken stream in ${preview ? "preview" : "a visitor session with blocked storage"}`, async (t) => {
    const dom = new JSDOM("<div id='chat'></div>", { url: "https://chat.example/test" });
    const blockedStorage = () => { throw new dom.window.DOMException("Storage is blocked", "SecurityError"); };
    Object.defineProperty(dom.window, "sessionStorage", { get: blockedStorage });
    for (const [key, value] of Object.entries({
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { value, configurable: true });
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    t.after(() => dom.window.close());

    let stream: ReadableStreamDefaultController<Uint8Array>;
    let started: () => void;
    let rejectNext = false;
    const encoder = new TextEncoder();
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/ticket")) {
        return Response.json({ data: { ticket: JSON.parse(String(init.body)).store ? "trial" : "", messages: [] } });
      }
      assert.ok(url.endsWith("/message"));
      if (rejectNext) return new Response(null, { status: 503 });
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
          started();
        },
      }));
    });
    const frame = (event: string, data: Record<string, unknown>) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    let chat: ReturnType<typeof useChatSession>;
    function Harness() {
      const session = useChatSession({ locale: "en", errorLabel: "Reply interrupted", preview, previewPath: "/test" });
      useLayoutEffect(() => { chat = session; });
      return null;
    }
    const root = createRoot(dom.window.document.getElementById("chat")!);
    try {
      await act(async () => root.render(createElement(Harness)));
      for (const complete of [true, false]) {
        await act(async () => chat.setDraft("Question"));
        const streaming = new Promise<void>((resolve) => { started = resolve; });
        let sending: Promise<void>;
        await act(async () => {
          sending = chat.send();
          await streaming;
        });
        assert.deepEqual(chat!.messages.at(-1), { kind: "thought", role: "assistant", phase: "waiting", steps: [] });
        const tool = "cms.entry.search.public";
        await act(async () => stream.enqueue(encoder.encode(frame("status", { name: tool, phase: "start" }))));
        assert.deepEqual(chat!.messages.at(-1), { kind: "thought", role: "assistant", phase: "waiting", steps: [{ name: tool, running: true }] });
        if (complete) {
          await act(async () => stream.enqueue(encoder.encode(frame("status", { name: tool, phase: "end", failed: true }))));
          assert.deepEqual(chat!.messages.at(-1), { kind: "thought", role: "assistant", phase: "waiting", steps: [{ name: tool, running: false, failed: true }] });
        }
        await act(async () => {
          stream.enqueue(encoder.encode(frame("text", { text: "One ", turnId: "turn" })));
        });
        const writing = chat!.messages.at(-2);
        assert.equal(writing?.kind === "thought" && writing.phase, "writing");
        await act(async () => {
          const tail = frame("text", { text: "two ", turnId: "turn" }) + frame("text", { text: "three", turnId: "turn" });
          stream.enqueue(encoder.encode(tail + (complete ? frame("done", {}) : "")));
          stream.close();
          await sending;
        });
        const reply = chat!.messages.filter((row) => row.kind === "text").slice(-2).map((row) => row.text);
        assert.deepEqual(reply, ["Question", "One two three"]);
        assert.deepEqual(chat!.messages.at(-2), { kind: "thought", role: "assistant", phase: complete ? "complete" : "failed", steps: [{ name: tool, running: false, failed: true }] });
        assert.equal(chat!.error, complete ? "" : "Reply interrupted");
      }
      rejectNext = true;
      const transcript = chat!.messages;
      await act(async () => chat.setDraft("Retry me"));
      await act(async () => chat.send());
      assert.deepEqual(chat!.messages, transcript);
      assert.equal(chat!.draft, "Retry me");
    } finally {
      await act(async () => root.unmount());
    }
  });
}
