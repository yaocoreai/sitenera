import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { useEditorPickerRequest } from "../src/common/agent/editor-picker-request.ts";
import { FormDraftSourceContext, usePickerTarget } from "../src/common/form/form-draft-source.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../src/api/http/error.ts";
import { ComponentAgentContext, mergeComponentAgents, type ComponentAgent } from "../src/common/agent/components.ts";
import { createOperationJournal } from "../src/common/agent/operations.ts";
import { defineResourcePickerAdapter, ResourcePickerAgent, resourcePickerAgent, type PickerState } from "../src/common/agent/picker.ts";
import { settlePickerRegistration } from "../src/common/agent/picker-registration.ts";
import { cmsAssetApi } from "../src/api/modules/cms-asset.ts";
import { capturePickerTarget } from "../src/common/form/form-draft-source.ts";
import { defineAppForm, mergeFormControlLayers } from "../src/common/form/registry.ts";

const signal = new AbortController().signal;
const revision = crypto.randomUUID();
const candidate = (id: string) => ({ id, label: id });

function picker(overrides: Partial<PickerState> = {}): PickerState {
  return {
    kind: "moduleEntry", target: { moduleId: "products" }, scope: "picker",
    status: "ready", multiple: true, maximum: 2, revision,
    candidates: [candidate("products:current")], selected: [candidate("products:other-page")],
    setSelection: () => {}, apply: () => true, cancel: () => {}, ...overrides,
  };
}

test("multi-select retains an already selected entry from another page and rejects stale or invalid replacements", async () => {
  const selected: string[][] = [];
  const { actions } = resourcePickerAgent(picker({ setSelection: (ids) => selected.push([...ids]) }));
  const set = (ids: string[], selectionRevision = revision) => actions.setSelection!.execute({ ids, selectionRevision }, signal);
  assert.equal((await set(["products:other-page", "products:current"])).status, "ok");
  assert.deepEqual(selected, [["products:other-page", "products:current"]]);
  assert.equal((await set(["products:current", "products:current"])).status, "unavailable");
  assert.equal((await set(["unseen"])).status, "unavailable");
  assert.equal((await set(["products:current"], crypto.randomUUID())).status, "unavailable");
  assert.equal((await resourcePickerAgent(picker({ multiple: false })).actions.setSelection!.execute({
    selectionRevision: revision, ids: ["products:other-page", "products:current"],
  }, signal)).status, "unavailable");
  assert.equal(selected.length, 1);
});

test("entry picker candidates preserve the path and remark for disambiguation", async () => {
  const page = { id: "page:about", label: "About Us", path: "/about", remark: "Company introduction" };
  const { actions } = resourcePickerAgent(picker({ candidates: [page] }));
  const result = await actions.listCandidates!.execute({}, signal);
  assert.deepEqual(result.output?.candidates, [page]);
});

test("a stale parent target prevents apply and reordering invalidates a positional snapshot", async () => {
  const form = { links: ["first", "second"] };
  const current = capturePickerTarget(() => form);
  let applied = false;
  const { actions } = resourcePickerAgent(picker({ current, apply: () => { applied = true; return true; } }));
  form.links.reverse();
  assert.equal((await actions.applySelection!.execute({ selectionRevision: revision }, signal)).status, "unavailable");
  assert.equal(applied, false);
});

test("a parent rejection returns an unavailable picker receipt", async () => {
  const { actions } = resourcePickerAgent(picker({ apply: () => false }));
  assert.deepEqual(await actions.applySelection!.execute({ selectionRevision: revision }, signal), {
    status: "unavailable", output: { reason: "selection_not_applied" },
  });
});

test("a picker only requests parent read-back after the reference was written", async () => {
  const expected = [{ reference: "asset.image", id: "image-1" }];
  let written = false;
  const readBackControl = () => {
    assert.equal(written, true);
    return { formId: "button", formPath: "buttons.1", field: "icon", expected };
  };
  const pickerInput = picker({
    kind: "asset", selected: [candidate("image-1")],
    readBackControl,
    apply: () => { written = true; return true; },
  });
  const execute = (state: PickerState) =>
    resourcePickerAgent(state).actions.applySelection!.execute({ selectionRevision: revision }, signal);
  assert.equal((await execute({ ...pickerInput, apply: () => false })).status, "unavailable");
  assert.equal(written, false);
  const result = await execute(pickerInput);
  assert.deepEqual("readBackControl" in result ? result.readBackControl : undefined,
    { formId: "button", formPath: "buttons.1", field: "icon", expected });
});

test("picker lists long resource keys as reusable references and bounds each selection request", async () => {
  const ids = [
    "source:folder/" + "segment/".repeat(40) + "file.jpg",
    ...Array.from({ length: 25 }, (_, i) => "a".repeat(245) + i),
  ];
  const scope = {};
  let selected: readonly string[] = [];
  const input = picker({ candidates: ids.map(candidate), selected: [], maximum: 30, setSelection: (next) => { selected = next; } });
  const listed = await resourcePickerAgent(input, scope).actions.listCandidates!.execute({}, signal);
  const keys = (listed as { output: { candidates: { id: string }[] } }).output.candidates.map(({ id }) => id);
  assert.equal(keys.length, ids.length);
  assert.notEqual(keys[0], ids[0]);
  const args = { ids: keys.slice(0, 25), mode: "replace", selectionRevision: input.revision };
  assert.ok(JSON.stringify(args).length < 8192);
  const initial = resourcePickerAgent(input, scope);
  assert.equal((await initial.actions.setSelection!.execute({ ...args, ids: Array.from({ length: 40 }, (_, i) => "a".repeat(245) + i) }, signal)).status, "invalid_args");
  assert.equal((await initial.actions.setSelection!.execute(args, signal)).status, "ok");
  assert.deepEqual(selected, ids.slice(0, 25));
  const changed = { ...input, revision: crypto.randomUUID(), selected: selected.map(candidate) };
  const next = resourcePickerAgent(changed, scope);
  assert.equal((await next.actions.setSelection!.execute({ ...args, ids: [keys[25]!], mode: "add" }, signal)).status, "unavailable");
  assert.equal((await next.actions.setSelection!.execute({
    ids: [keys[25]!], mode: "add", selectionRevision: changed.revision,
  }, signal)).status, "ok");
  assert.deepEqual(selected, ids);
  const elsewhere = resourcePickerAgent(input, {});
  assert.equal((await elsewhere.actions.setSelection!.execute({ ...args, ids: [keys[0]!] }, signal)).status, "unavailable");
});

test("only the top picker can mutate; confirming a child fills the link draft before outer apply", async () => {
  let linkDraft: string | undefined;
  let applied: string | undefined;
  const child = new AbortController();
  const outer: ComponentAgent = { id: "link", kind: "picker", signal, modalPath: ["link"],
    read: () => resourcePickerAgent(picker({ kind: "link", apply: () => { applied = linkDraft; return true; } })) };
  const inner: ComponentAgent = { id: "child", kind: "picker", signal: child.signal, modalPath: ["link", "asset"],
    read: () => resourcePickerAgent(picker({ kind: "asset", apply: () => {
      linkDraft = "asset-id";
      child.abort();
      return true;
    } })) };
  const nested = mergeComponentAgents(undefined, [outer, inner], undefined, { activePath: ["link", "asset"], confirmationPending: false })!;
  assert.equal(nested.actions["picker.link.applySelection"], undefined);
  const requested = await nested.actions["picker.child.applySelection"]!.execute({ selectionRevision: revision }, signal);
  assert.deepEqual(requested, { status: "ok", output: { requestedCount: 1 } });
  assert.equal(linkDraft, "asset-id");
  assert.equal(applied, undefined);
  assert.equal((await nested.actions["picker.child.applySelection"]!.execute({ selectionRevision: revision }, signal)).status, "unavailable");
  const parent = mergeComponentAgents(undefined, [outer], undefined, { activePath: ["link"], confirmationPending: false })!;
  await parent.actions["picker.link.applySelection"]!.execute({ selectionRevision: revision }, signal);
  assert.equal(applied, "asset-id");
});

test("registration is a write and records partial results without changing the parent draft", async () => {
  const selected = [{ id: "unregistered", requiresRegistration: true, label: "File" }];
  const { actions } = resourcePickerAgent(picker({ kind: "asset", selected, register: async () => ({ status: "ok" }) }));
  assert.equal(actions.applySelection, undefined);
  assert.equal(actions.registerAndApply?.interfaceOnly, undefined);
  const journal = createOperationJournal();
  const receipt = journal.start({ name: "registerAndApply", description: "Register", affects: "Assets", target: {} });
  let applied = false;
  const result = await settlePickerRegistration(
    ["first", "second"], (id) => id,
    async (id) => { if (id === "second") throw new HttpError("private payload", { kind: "network" }); return { value: "registered-first", registration: "registered" }; },
    () => { applied = true; return { applied: true }; },
  );
  receipt.report(result);
  const lookup = await journal.lookup.execute({}, signal);
  assert.equal(result.outcome, "partial");
  assert.equal(applied, false);
  assert.match(JSON.stringify(lookup), /registered-first/);
  assert.match(JSON.stringify(lookup), /outcome_unknown/);
  assert.doesNotMatch(JSON.stringify(lookup), /private payload/);
  const issue = { code: "picker_target_changed", message: "The picker is no longer current." };
  const afterClose = await settlePickerRegistration(["first"], (id) => id, async () => ({ value: "registered-first", registration: "registered" }),
    () => ({ applied: false, issue }));
  assert.equal(afterClose.outcome, "partial");
  assert.equal(afterClose.data?.applied, false);
  assert.deepEqual(afterClose.issues, [issue]);
});

test("a concurrently registered asset fills the draft without reporting a new write", async () => {
  const result = await settlePickerRegistration(["storage-file"], (id) => id, async () => ({
    value: "existing-asset", registration: "already_registered",
  }), (resolved) => {
    assert.deepEqual(resolved, ["existing-asset"]);
    return { applied: true };
  });
  assert.equal(result.outcome, "no_changes");
  assert.equal(result.data?.applied, true);
  assert.equal(result.data?.registered, 0);
  assert.equal(result.data?.alreadyRegistered, 1);
});

test("overriding a control replaces its registration and its picker adapter together", () => {
  const base = () => null;
  const override = () => null;
  const registered = { component: base, agent: defineResourcePickerAdapter("moduleEntry") };
  const app = defineAppForm({ registrations: [{ key: "module", controls: { "cms-module": registered } }] });
  assert.equal(app.controls["cms-module"], registered);
  assert.deepEqual(registered.agent.bind("category"), { kind: "moduleEntry", field: "category" });
  const resolved = mergeFormControlLayers({}, [app.controls], { "cms-module": override });
  assert.equal(resolved["cms-module"], override);
});

test("existing assets cannot turn a rejected registration into a partial write", async () => {
  const result = await settlePickerRegistration(["old", "new"], (id) => id, async (id) => {
    if (id === "new") throw new HttpError("denied", { status: 403 });
    return { value: id, registration: "existing" };
  }, () => assert.fail("The draft must not be updated"));
  assert.equal(result.outcome, "rejected");
  assert.equal(result.data?.registered, 0);
});

test("storage registration checks returned identities and keeps the service asset state", async (t) => {
  const assetId = "00000000-0000-4000-8000-000000000001";
  const sourceId = "00000000-0000-4000-8000-000000000002";
  const storageEntryId = "00000000-0000-4000-8000-000000000003";
  const asset = {
    assetId, extensionId: assetId, sourceId, resourceId: storageEntryId,
    extensionStatus: "inactive", assetType: "image", resolution: "resolved", title: "Existing asset",
  };
  let payload: unknown;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.pathname, "/_/admin/cms-asset/storage-ensure");
    return Response.json({ data: payload });
  });
  const ensure = () => cmsAssetApi.storage.ensure({ sourceId, storageEntryId });
  for (const candidate of [
    { created: true, asset },
    { assetId, created: true, asset: { ...asset, resourceId: sourceId } },
  ]) {
    payload = candidate;
    await assert.rejects(ensure(), (error: HttpError) => error.code === "cms_asset_registration_invalid_response");
    const receipt = await settlePickerRegistration([storageEntryId], (id) => id, async () => ({
      value: (await ensure()).assetId, registration: "registered",
    }), () => assert.fail("An unconfirmed response must not update the draft"));
    assert.equal(receipt.outcome, "outcome_unknown");
    assert.equal(receipt.data?.unconfirmedRegistrations, 1);
  }
  payload = { assetId, created: false, asset };
  const confirmed = await ensure();
  assert.deepEqual(confirmed.asset, asset);
  assert.equal(confirmed.created, false);
});

test("registration summary distinguishes confirmed writes from unconfirmed outcomes after a partial write", async () => {
  const result = await settlePickerRegistration(["denied", "confirmed", "unconfirmed"], (id) => id, async (id) => {
    if (id === "denied") throw new HttpError("denied", { status: 403 });
    if (id === "unconfirmed") throw new HttpError("upstream", { status: 503, kind: "server" });
    return { value: id, registration: "registered" };
  }, () => assert.fail("The draft must not be updated while a registration is unconfirmed"));
  assert.equal(result.outcome, "partial");
  assert.equal(result.data?.applied, false);
  assert.equal(result.data?.registered, 1);
  assert.equal(result.data?.unconfirmedRegistrations, 1);
  assert.equal(result.issues?.[0]?.message, "The service did not confirm the write.");
});

test("registration receipts remain readable if the parent callback throws and include later result pages", async () => {
  const journal = createOperationJournal();
  const operation = journal.start({ name: "registerAndApply", description: "Register", affects: "Assets", target: {} });
  const items = Array.from({ length: 61 }, (_, index) => String(index));
  const resolution = await settlePickerRegistration(items, (id) => id, async (id) => ({
    value: "asset-" + id, registration: "registered",
  }), () => { throw new Error("unverified UI"); });
  operation.report(resolution);
  assert.equal(resolution.outcome, "partial");
  assert.equal(resolution.data?.applied, null);
  const first = operation.output(resolution);
  assert.equal(first.data?.nextResourceOffset, 20);
  const last = await journal.lookup.execute({ operationId: first.operationId, resourceOffset: 60 }, signal);
  assert.equal(last.status, "ok");
  assert.match(JSON.stringify(last), /asset-60/);
  assert.doesNotMatch(JSON.stringify(last), /asset-59|unverified UI/);
});

test("an explicit whole-selection editor can commit an empty list", async () => {
  let applied = false;
  const state = picker({ selected: [], apply: () => { applied = true; return true; } });
  assert.equal(resourcePickerAgent(state).actions.applySelection, undefined);
  const edit = resourcePickerAgent({ ...state, allowEmpty: true });
  assert.equal((await edit.actions.applySelection!.execute({ selectionRevision: revision }, signal)).status, "ok");
  assert.equal(applied, true);
});

test("standard picker pagination validates the live target and does not mutate selection", async () => {
  const pages: number[] = [];
  let current = true;
  const state = picker({
    current: () => current,
    pagination: { page: 1, totalPages: 3, changePage: (page) => { pages.push(page); } },
    setSelection: () => assert.fail("paging delegates selection policy to its owner"),
  });
  const { actions } = resourcePickerAgent(state);
  const initial = await actions.inspect!.execute({}, signal);
  assert.equal(initial.output?.totalPages, 3);
  assert.equal((await actions.goToPage!.execute({ page: 2 }, signal)).status, "ok");
  assert.equal((await actions.goToPage!.execute({ page: 4 }, signal)).status, "unavailable");
  current = false;
  assert.equal((await actions.goToPage!.execute({ page: 3 }, signal)).status, "unavailable");
  assert.deepEqual(pages, [2]);
});

test("a busy picker does not advertise a cancellation it cannot perform", () => {
  const agent = resourcePickerAgent(picker({ status: "loading", canCancel: false }));
  assert.equal(agent.actions.cancel, undefined);
  assert.equal(agent.actions.applySelection, undefined);
  assert.equal(agent.actions.inspect?.readOnly, true);
});

test("selection can be accumulated or reduced in chunks within the same picker", async () => {
  const old = Array.from({ length: 150 }, (_, index) => candidate("old-" + index));
  const next = Array.from({ length: 50 }, (_, index) => candidate("next-" + index));
  let result: readonly string[] = [];
  const agent = resourcePickerAgent(picker({ selected: old, candidates: next, maximum: 200, setSelection: (ids) => { result = ids; } }));
  const run = (mode: string, ids: string[]) => agent.actions.setSelection!.execute({ mode, ids, selectionRevision: revision }, signal);
  assert.equal((await run("add", next.map(({ id }) => id))).status, "ok");
  assert.equal(result.length, 200);
  assert.equal(result.at(-1), "next-49");
  assert.equal((await run("remove", ["next-0"])).status, "unavailable");
  assert.equal((await run("remove", ["old-0"])).status, "ok");
  assert.equal(result.length, 149);
  assert.equal(result[0], "old-1");
});

test("nested resource picker reads the parent draft and editor requests settle when their owner changes", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.getElementById("root")!);
  try {
    let row: { icon: string } | undefined = { icon: "old-icon" };
    const source = { read: () => row, subscribe: () => () => {} };
    const form = { icon: "old-icon" };
    const responses: (string | null)[] = [];
    type Request = { current?: () => boolean; resolve: (value: string | null) => void };
    let capture: ReturnType<typeof usePickerTarget>;
    let pending: Request | undefined;
    let open: (request: Request) => void;
    function Editor({ scope }: { scope: string }) {
      capture = usePickerTarget(() => form, scope, true);
      [pending, open] = useEditorPickerRequest<Request>(scope, capture);
      return null;
    }
    async function render(scope: string) {
      await act(() => root.render(createElement(FormDraftSourceContext.Provider, { value: source }, createElement(Editor, { scope }))));
    }
    const resolve = (value: string | null) => responses.push(value);
    await render("first");
    const original = capture!();
    assert.equal(original(), true);
    row = undefined;
    assert.equal(original(), false);
    assert.equal(capture!()(), false);
    await act(() => open!({ resolve }));
    assert.deepEqual(responses, [null]);
    assert.equal(pending, undefined);

    row = { icon: "old-icon" };
    await act(() => open!({ resolve }));
    const oldRequest = pending!;
    assert.equal(oldRequest.current?.(), true);
    await render("second");
    assert.deepEqual(responses, [null, null]);
    assert.equal(oldRequest.current?.(), false);
    assert.equal(pending, undefined);

    await act(() => open!({ resolve }));
    await act(() => oldRequest.resolve("late result"));
    assert.ok(pending);
    await act(() => pending!.resolve("new-icon"));
    assert.deepEqual(responses, [null, null, "new-icon"]);
  } finally {
    await act(() => root.unmount());
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    dom.window.close();
  }
});

test("a mounted picker rejects a selection revision after a candidate changes path without changing ID", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.getElementById("root")!);
  try {
    let mounted: ComponentAgent | undefined;
    let selected: readonly string[] = [];
    const register = (agent: ComponentAgent) => { mounted = agent; return () => { mounted = undefined; }; };
    const render = (path: string) => act(() => root.render(createElement(ComponentAgentContext.Provider, { value: register },
      createElement(ResourcePickerAgent, picker({
        candidates: [{ ...candidate("about"), path }],
        setSelection: (ids) => { selected = ids; },
      })))));
    await render("/about");
    const first = mounted!.read().context.selectionRevision;
    await render("/company");
    const { context, actions } = mounted!.read();
    assert.notEqual(context.selectionRevision, first);
    assert.deepEqual(await actions.setSelection!.execute({ selectionRevision: first, ids: ["about"] }, signal), {
      status: "unavailable", output: { reason: "selection_changed" },
    });
    assert.deepEqual(selected, []);
    assert.equal((await actions.setSelection!.execute({ selectionRevision: context.selectionRevision, ids: ["about"] }, signal)).status, "ok");
    assert.deepEqual(selected, ["about"]);
  } finally {
    await act(() => root.unmount());
    Object.assign(globalThis, previous);
    dom.window.close();
  }
});
