import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";
import type { ComponentAgent } from "../src/common/agent/components";
import type { AssistantModalHost } from "../src/common/agent/modal";

test("manual and Agent entry creation use the normal form feedback without recovery", async () => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot, configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("https://site.example") },
  });
  const dom = new JSDOM('<div id="root"></div>', { url: "https://admin.example", pretendToBeVisual: true });
  const { window } = dom;
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    CustomEvent: window.CustomEvent,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLSelectElement: window.HTMLSelectElement,
    DocumentFragment: window.DocumentFragment,
    MutationObserver: window.MutationObserver,
    sessionStorage: window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  };
  const original = { ...Object.fromEntries(Object.keys(globals).map((name) => [name, Reflect.get(globalThis, name)])), fetch: globalThis.fetch };
  Object.assign(globalThis, globals);
  const root = createRoot(document.getElementById("root")!);
  const container = document.body;
  try {
    const { QueryClient, QueryClientProvider, QueryObserver, onlineManager } = await server.ssrLoadModule("@tanstack/react-query");
    const { TooltipProvider } = await server.ssrLoadModule("/common/ui/tooltip.tsx");
    const { AppFormPublicationProvider, FormControlLayer } = await server.ssrLoadModule("/common/form/registry-context.tsx");
    const { bindAppFormLoader } = await server.ssrLoadModule("/common/form/app-form-load.ts");
    const { builtinFormControls } = await server.ssrLoadModule("/common/form/form-control-registry.tsx");
    const { SiteModuleEntrySheet } = await server.ssrLoadModule("/features/cms/modules/components/site-module-entry-edit-sheet.tsx");
    const { PageDialog } = await server.ssrLoadModule("/common/shell/page-dialog.tsx");
    const { CmsSiteProvider, cmsSiteQueryKey } = await server.ssrLoadModule("/features/cms/site/site-state.tsx");
    const { ThemeSettingTextSource } = await server.ssrLoadModule("/features/cms/theme/components/theme-setting-texts.tsx");
    const { commitPublishedAppForm } = await server.ssrLoadModule("/features/cms/form/published-app-form.ts");
    const { ComponentAgentContext, mergeComponentAgents } = await server.ssrLoadModule("/common/agent/components.ts") as typeof import("../src/common/agent/components");
    const { AssistantModalContext, activeAssistantModal, closeAssistantPanel } = await server.ssrLoadModule("/common/agent/modal.ts") as typeof import("../src/common/agent/modal");
    const { OperationJournalContext, createOperationJournal } = await server.ssrLoadModule("/common/agent/operations.ts");
    const { agent: entryPageAgent } = await server.ssrLoadModule("/features/cms/modules/agent/context.ts") as typeof import("../src/features/cms/modules/agent/context");
    bindAppFormLoader(async () => ({ controls: builtinFormControls, columnValues: {} }));
    commitPublishedAppForm({ names: new Set(["text"]), mappers: { text: () => [] }, queryFields: new Map(),
      columnResourceLabels: new Map(), fieldTypes: new Map() });
    const query = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } });
    query.setQueryData(cmsSiteQueryKey, { id: "site" });
    const journal = createOperationJournal();
    const agents = new Set<ComponentAgent>();
    const hosts = new Set<AssistantModalHost>();
    const activePanel = () => activeAssistantModal([...hosts]);
    const listeners = new Set<() => void>();
    const notifyPanels = () => { for (const listener of listeners) listener(); };
    const modalContext = {
      register(host: AssistantModalHost) {
        hosts.add(host);
        notifyPanels();
        return () => { hosts.delete(host); notifyPanels(); };
      },
      canAutoClose: (id: string) => activePanel()?.id === id,
      closePanel: (id: string, signal: AbortSignal) => closeAssistantPanel(
        id, () => ({ hosts: [...hosts], activeModal: activePanel(), confirmationPending: false }), signal,
        (listener) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      ),
    };
    const register = (agent: ComponentAgent) => {
      agents.add(agent);
      return () => { agents.delete(agent); };
    };
    const requests: {
      body: { requestId: string; remark: string };
      result: ReturnType<typeof Promise.withResolvers<Response>>;
    }[] = [];
    const propertyWrites: { values: unknown; expectedRevision: number; result: ReturnType<typeof Promise.withResolvers<Response>> }[] = [];
    let storedProperties: Record<string, unknown> = {};
    let propertyRevision = 1;
    let savedRow: Record<string, unknown> | undefined;
    let detailReadFailed = false;
    let deferredDetailRead: ReturnType<typeof Promise.withResolvers<Response>> | undefined;
    let deferredDetailSignal: AbortSignal | null | undefined;
    let deferredPropertyRead: ReturnType<typeof Promise.withResolvers<Response>> | undefined;
    let offlinePropertyWrites = 0;
    let propertyReads = 0;
    globalThis.fetch = async (url, init) => {
      const endpoint = new URL(String(url));
      if (endpoint.pathname === "/_/admin/cms-field/read") {
        propertyReads += 1;
        if (deferredPropertyRead) {
          const { promise } = deferredPropertyRead;
          deferredPropertyRead = undefined;
          return promise;
        }
        if (!onlineManager.isOnline()) throw new TypeError("Failed to fetch");
        return Response.json({ data: { revision: propertyRevision, fields: storedProperties } });
      }
      if (endpoint.pathname === "/_/admin/cms-entry/read") {
        if (deferredDetailRead) {
          deferredDetailSignal = init?.signal;
          return deferredDetailRead.promise;
        }
        if (detailReadFailed) return Response.json({ error: { message: "Entry detail unavailable" } }, { status: 503 });
        return Response.json({ data: savedRow });
      }
      if (endpoint.pathname === "/_/admin/cms-field/save") {
        if (!onlineManager.isOnline()) {
          offlinePropertyWrites += 1;
          throw new TypeError("Failed to fetch");
        }
        const result = Promise.withResolvers<Response>();
        const { values, expectedRevision } = JSON.parse(String(init?.body));
        propertyWrites.push({ values, expectedRevision, result });
        return result.promise;
      }
      assert.equal(endpoint.href, "https://site.example/_/admin/cms-entry/create");
      assert.equal(init?.method, "POST");
      const result = Promise.withResolvers<Response>();
      requests.push({ body: JSON.parse(String(init?.body)), result });
      return result.promise;
    };
    const created: Record<string, unknown>[] = [];
    let autoClosed = false;
    const module = { id: "module", siteId: "site", type: "model", key: "tags", routePrefix: "" };
    const oldRecoveryKey = 'cms.entry-create:["site","module"]';
    const oldRecovery = JSON.stringify({ input: { moduleId: "module", requestId: "stale" }, properties: {} });
    window.sessionStorage.setItem(oldRecoveryKey, oldRecovery);
    const definitions = [{ id: "field", ownerId: "module", targetType: "siteModuleEntry",
      key: "label", label: "Label", type: "text", status: "active" }];
    function Host({ withProperties = false, definitionsUnavailable = false }: {
      withProperties?: boolean;
      definitionsUnavailable?: boolean;
    }) {
      const [open, setOpen] = useState(true);
      const [entry, setEntry] = useState<Record<string, unknown>>();
      return createElement(SiteModuleEntrySheet, {
        open,
        onOpenChange: (next: boolean) => { autoClosed = !next; setOpen(next); },
        module, modules: [module], definitions: withProperties ? definitions : [], entry,
        definitionsError: definitionsUnavailable ? "Temporarily unavailable" : undefined,
        onCreated(saved: Record<string, unknown>) { created.push(saved); setEntry(saved); },
      });
    }
    const render = (element: ReturnType<typeof createElement>) => act(async () => root.render(createElement(QueryClientProvider, { client: query },
      createElement(CmsSiteProvider, null, createElement(TooltipProvider, null, createElement(OperationJournalContext.Provider, { value: journal },
        createElement(ComponentAgentContext.Provider, { value: register },
          createElement(AppFormPublicationProvider, { ready: true, error: null },
            createElement(FormControlLayer, { registry: builtinFormControls },
              createElement(ThemeSettingTextSource, null,
                createElement(AssistantModalContext.Provider, { value: modalContext }, element)))))))))));
    await render(createElement(Host));
    const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const discover = () => mergeComponentAgents(entryPageAgent({
      module: { id: module.id, key: module.key, name: "Tags", type: "model", status: "active", visibility: "public" },
      selectedEntries: [],
      selectionVersion: crypto.randomUUID(),
      editorOpen: Boolean(activePanel()),
      batchOpen: false,
      busy: false,
      canCreate: true,
      canUpdate: true,
      readStoredEntry: async () => undefined,
      openCreate: () => false,
      openEditor: async (id) => ({ status: "ok", output: { entryId: id } }),
      openBatchUpdate: () => false,
    }), agents, undefined, { activePath: activePanel()?.path, confirmationPending: false })!;
    const getAction = (suffix: string) => {
      const actions = mergeComponentAgents(undefined, agents, undefined, {
        activePath: activePanel()?.path, confirmationPending: false,
      })?.actions ?? {};
      const action = Object.entries(actions).find(([name]) => name.endsWith(`.${suffix}`))?.[1];
      assert.ok(action, suffix);
      return action;
    };
    const signal = new AbortController().signal;
    const readRevision = async () => {
      const result = await getAction("inspect").execute({}, signal);
      assert.equal(result.status, "ok");
      const { draftRevision } = result.output as { draftRevision: string };
      assert.equal(typeof draftRevision, "string");
      return draftRevision;
    };
    const assertNoRecovery = () => {
      assert.doesNotMatch(container.textContent!, /Retry entry creation|Discard entry recovery|Entry creation may have succeeded/);
      assert.equal(window.sessionStorage.getItem(oldRecoveryKey), oldRecovery);
    };
    assertNoRecovery();
    assert.ok(submit());
    assert.ok(activePanel());
    assert.equal(discover().actions.openEditor, undefined);
    const remark = "Keep this draft after failure";
    await act(async () => {
      const draftRevision = await readRevision();
      const result = await getAction("setValues").execute({ draftRevision, values: { remark } }, signal);
      assert.equal(result.status, "ok");
    });
    await act(async () => submit().click());
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.body.remark, remark);
    assert.equal(submit().disabled, true);
    const busy = await getAction("close").execute({}, signal);
    assert.deepEqual(busy, { status: "unavailable", output: { reason: "form_busy" } });
    assertNoRecovery();
    await act(async () => requests[0]!.result.resolve(Response.json({ error: { message: "Write rejected" } }, { status: 409 })));
    assert.match(container.textContent!, /Write rejected/);
    assert.equal(submit().disabled, false);
    assert.equal(container.querySelector("textarea")?.value, remark);
    const dirty = await getAction("close").execute({}, signal);
    assert.deepEqual(dirty, { status: "unavailable", output: { reason: "unsaved_form_draft" } });
    assert.equal(created.length, 0);
    const failed = await journal.lookup.execute({}, signal);
    assert.equal(failed.output.outcome, "rejected");
    assertNoRecovery();

    let offlineSubmission!: ReturnType<ReturnType<typeof getAction>["execute"]>;
    try {
      onlineManager.setOnline(false);
      await act(async () => {
        const draftRevision = await readRevision();
        offlineSubmission = getAction("createEntry").execute({ draftRevision }, signal);
      });
      assert.equal(requests.length, 2, "an offline submission should attempt the request immediately");
      await act(async () => {
        requests[1]!.result.reject(new TypeError("Failed to fetch"));
        const result = await offlineSubmission;
        assert.equal(result.status, "ok");
        assert.equal((result.output as { outcome?: string }).outcome, "outcome_unknown");
      });
      assert.match(container.textContent!, /The service could not be reached/);
      assert.equal(submit().disabled, false);
      assertNoRecovery();
    } finally {
      await act(async () => { onlineManager.setOnline(true); });
    }
    assert.equal(requests.length, 2);

    const action = getAction("createEntry");
    const draftRevision = await readRevision();
    let agentResult!: ReturnType<typeof action.execute>;
    await act(async () => { agentResult = action.execute({ draftRevision }, signal); });
    assert.equal(requests.length, 3);
    assert.equal(requests[2]!.body.remark, remark);
    assert.notEqual(requests[0]!.body.requestId, "stale");
    assert.equal(new Set(requests.map(({ body }) => body.requestId)).size, 3);
    assertNoRecovery();
    const saved = { id: "entry", moduleId: "module", revision: 1, status: "active" };
    const animationFrame = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0;
    try {
      await act(async () => {
        requests[2]!.result.resolve(Response.json({ data: saved }));
        const result = await agentResult;
        assert.equal(result.status, "ok");
        assert.equal((result.output as { outcome?: string }).outcome, "saved");
      });
      assert.equal(autoClosed, true, "saved entries should close even when animation frames are suspended");
    } finally {
      globalThis.requestAnimationFrame = animationFrame;
    }
    assert.deepEqual(created, [saved]);
    assert.equal(activePanel(), undefined);
    assert.deepEqual(await discover().actions.openEditor!.execute({ entryId: saved.id }, signal), {
      status: "ok", output: { entryId: saved.id },
    });
    assert.equal(container.querySelector('[data-slot="sheet-content"]'), null);
    assertNoRecovery();

    const listKey = ["cms", "site-module-entries", module.id];
    for (const scenario of ["blank", "clean", "dirty", "partial", "refresh-error", "slow-detail", "slow-reference", "offline-read", "offline-write"]) {
      autoClosed = false;
      storedProperties = scenario === "partial" ? { label: "Current service value" } : {};
      propertyRevision = 1;
      const expectedWrites = propertyWrites.length + 1;
      const readsBeforeCreate = propertyReads;
      const readGate = scenario === "offline-write" ? Promise.withResolvers<Response>() : undefined;
      deferredPropertyRead = readGate;
      await render(createElement(Host, { key: scenario, withProperties: true }));
      await act(async () => { await getAction("selectTab").execute({ tab: "properties" }, signal); });
      if (scenario !== "blank") {
        await act(async () => {
          const draftRevision = await readRevision();
          const result = await getAction("setValues").execute({ draftRevision, values: { label: scenario } }, signal);
          assert.equal(result.status, "ok");
        });
      }
      const create = getAction("createEntry");
      const draftRevision = await readRevision();
      await act(async () => { agentResult = create.execute({ draftRevision }, signal); });
      savedRow = { ...saved, id: scenario };
      let operationId!: string;
      if (scenario === "offline-read") onlineManager.setOnline(false);
      await act(async () => {
        requests.at(-1)!.result.resolve(Response.json({ data: savedRow }));
        const result = await agentResult;
        const receipt = result.output as { operationId: string; outcome?: string };
        assert.equal(receipt.outcome, scenario === "blank" ? "saved" : "accepted");
        operationId = receipt.operationId;
      });
      if (scenario === "blank") {
        assert.equal(autoClosed, true);
        assert.equal(propertyReads, readsBeforeCreate);
        assert.equal(propertyWrites.length, expectedWrites - 1);
        continue;
      }
      if (scenario === "offline-read" || scenario === "offline-write") {
        try {
          if (readGate) {
            await act(async () => {
              onlineManager.setOnline(false);
              readGate.resolve(Response.json({ data: { revision: propertyRevision, fields: storedProperties } }));
            });
          }
          let result = await journal.lookup.execute({ operationId }, signal);
          for (let tries = 0; result.output?.outcome === "accepted" && tries < 30; tries += 1) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
            result = await journal.lookup.execute({ operationId }, signal);
          }
          assert.equal(result.output?.outcome, "partial", `${scenario} should settle promptly`);
          assert.equal(autoClosed, false);
          assert.equal(propertyWrites.length, expectedWrites - 1);
          assert.equal(offlinePropertyWrites, readGate ? 1 : 0);
        } finally {
          await act(async () => { onlineManager.setOnline(true); });
        }
        await act(async () => {
          await query.invalidateQueries({ queryKey: ["cms", "fixed-values", "siteModuleEntry", scenario] });
        });
        const propertyInput = () => container.querySelector<HTMLInputElement>('input[name="label"]');
        for (let tries = 0; !propertyInput() && tries < 30; tries += 1) {
          await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
        }
        assert.equal(propertyWrites.length, expectedWrites - 1, "reconnecting must not submit the draft");
        assert.equal(propertyInput()?.value, scenario);
        assert.deepEqual(await getAction("close").execute({}, signal), { status: "unavailable", output: { reason: "unsaved_form_draft" } });
        continue;
      }
      for (let tries = 0; propertyWrites.length < expectedWrites && tries < 30; tries += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      }
      assert.equal(propertyWrites.length, expectedWrites);
      const property = propertyWrites.at(-1)!;
      assert.deepEqual(property.values, { label: scenario });
      assert.equal(autoClosed, false);
      assert.deepEqual(await getAction("close").execute({}, signal), { status: "unavailable", output: { reason: "form_busy" } });
      if (scenario === "dirty") {
        await act(async () => {
          await getAction("selectTab").execute({ tab: "basic" }, signal);
        });
        await act(async () => {
          const currentRevision = await readRevision();
          const change = await getAction("setValues").execute({ draftRevision: currentRevision, values: { remark } }, signal);
          assert.equal(change.status, "ok");
        });
        savedRow = { ...savedRow, revision: 2, remark: "Newer saved remark" };
      }
      if (scenario === "partial") {
        propertyRevision = 2;
        storedProperties = { label: "Newer service value" };
        await act(async () => { property.result.resolve(Response.json({ error: { message: "Properties rejected" } }, { status: 409 })); });
        const result = await journal.lookup.execute({ operationId }, signal);
        assert.equal(result.output?.outcome, "partial", JSON.stringify(result));
        assert.equal(query.getQueryData(["cms", "fixed-values", "siteModuleEntry", scenario])?.revision, 2);
        assert.equal(autoClosed, false);
        assert.equal(container.querySelector<HTMLInputElement>('input[name="label"]')?.value, scenario);
        assert.deepEqual(await getAction("close").execute({}, signal), { status: "unavailable", output: { reason: "unsaved_form_draft" } });
        await render(createElement(Host, { key: scenario, withProperties: true, definitionsUnavailable: true }));
        await render(createElement(Host, { key: scenario, withProperties: true }));
        await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
        assert.equal(propertyWrites.length, expectedWrites, "remounting properties must not repeat the failed request");
        assert.equal(container.querySelector<HTMLInputElement>('input[name="label"]')?.value, scenario);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[role="tabpanel"][data-state="active"] button[type="submit"]')!.click();
        });
        assert.equal(propertyWrites.length, expectedWrites + 1);
        assert.deepEqual(propertyWrites.at(-1)!.values, { label: scenario });
        assert.equal(propertyWrites.at(-1)!.expectedRevision, 2);
      }
      storedProperties = { label: scenario };
      propertyRevision += 1;
      detailReadFailed = scenario === "refresh-error";
      const detailGate = scenario === "slow-detail" ? Promise.withResolvers<Response>() : undefined;
      deferredDetailRead = detailGate;
      const referenceGate = scenario === "slow-reference" ? Promise.withResolvers<unknown[]>() : undefined;
      let stopObserving: (() => void)[] = [];
      if (referenceGate) {
        stopObserving = [["resolve", "cms-entry", "test"], ["cms-module-entry-options", "test"]].map((queryKey) => {
          query.setQueryData(queryKey, []);
          return new QueryObserver(query, {
            queryKey, queryFn: () => referenceGate.promise, staleTime: Infinity,
          }).subscribe(() => {});
        });
        query.setQueryData(listKey, []);
      }
      if (detailReadFailed) query.setQueryData(listKey, []);
      await act(async () => { propertyWrites.at(-1)!.result.resolve(Response.json({ data: { revision: propertyRevision } })); });
      await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
      if (detailReadFailed) {
        assert.equal(query.getQueryState(listKey)?.isInvalidated, true, "saved properties must invalidate the list even if the detail read fails");
        detailReadFailed = false;
      }
      assert.equal((await journal.lookup.execute({ operationId }, signal)).output?.outcome, "saved");
      try {
        assert.equal(autoClosed, scenario !== "dirty", scenario);
        if (detailGate) assert.equal(deferredDetailSignal?.aborted, true);
        if (referenceGate) assert.equal(query.getQueryState(listKey)?.isInvalidated, true);
      } finally {
        if (referenceGate) {
          for (const stop of stopObserving) stop();
          await act(async () => { referenceGate.resolve([]); });
        }
        if (detailGate) {
          deferredDetailRead = undefined;
          const updates = created.length;
          await act(async () => { detailGate.resolve(Response.json({ data: savedRow })); });
          assert.equal(created.length, updates, "a closed editor must ignore its late detail response");
        }
      }
      assert.equal(Boolean(activePanel()), scenario === "dirty");
      if (scenario === "dirty") {
        assert.equal(container.querySelector("textarea")?.value, remark);
        assert.deepEqual(await getAction("close").execute({}, signal), { status: "unavailable", output: { reason: "unsaved_form_draft" } });
      }
    }

    function DialogHost() {
      const [open, setOpen] = useState(true);
      return createElement(PageDialog, { open, onOpenChange: setOpen, title: "Preview" });
    }
    await render(createElement(DialogHost));
    const closeAction = getAction("close");
    let closing!: ReturnType<typeof closeAction.execute>;
    await act(async () => { closing = closeAction.execute({}, signal); });
    assert.deepEqual(await closing, { status: "ok", output: { closed: true } });
    assert.equal(container.querySelector('[data-slot="dialog-content"]'), null);

    function SiblingDialogs({ label }: { label: string }) {
      return createElement("div", null,
        createElement(PageDialog, { open: true, onOpenChange() {}, title: label }),
        createElement(PageDialog, { open: true, onOpenChange() {}, title: "Top panel" }),
      );
    }
    await render(createElement(SiblingDialogs, { label: "Background panel" }));
    assert.equal(hosts.size, 2);
    const top = activePanel()?.id;
    assert.ok(top);
    await render(createElement(SiblingDialogs, { label: "Renamed background panel" }));
    assert.equal(activePanel()?.id, top, "renaming a lower panel should preserve the stack order");
    const refused = await getAction("close").execute({}, signal);
    assert.deepEqual(refused, { status: "unavailable", output: { reason: "panel_stayed_open" } });
    assert.equal(activePanel()?.id, top);
    query.clear();
  } finally {
    await act(async () => root.unmount());
    await server.close();
    dom.window.close();
    Object.assign(globalThis, original);
  }
});
