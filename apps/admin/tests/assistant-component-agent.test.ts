import { JSDOM } from "jsdom";
import { readTableCells, readTableRowActions } from "../src/common/table/agent-cells.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTable, getCoreRowModel, getExpandedRowModel, type TableState } from "@tanstack/react-table";
import { activeAssistantModal, closeAssistantPanels, type AssistantModalHost } from "../src/common/agent/modal.ts";
import { mergeComponentAgents } from "../src/common/agent/components.ts";
import { definePageAction } from "../src/common/agent/runtime.ts";
import { defineResourcePickerAdapter } from "../src/common/agent/picker.ts";
import { recordDetailsAgent, recordListDetailsAgent } from "../src/common/agent/record-details.ts";
import { z } from "zod";
import { cmsAssetAgentValue } from "../src/features/cms/form/asset-agent-value.ts";
import { dataAgent } from "../src/common/data/agent.ts";
import { readDataFilters, readMountedFilterState } from "../src/common/data/data-filter-agent.ts";
import { createFormDraftRevision, formAgent } from "../src/common/form/agent.ts";
import { tableAgent } from "../src/common/table/agent.ts";
import { paymentActivityAgent } from "../src/features/internal/payment/components/payment-activity-agent.ts";
import { paymentNotificationAgent } from "../src/features/internal/payment/components/payment-notification-agent.ts";
import { emptyPaymentFilters } from "../src/features/internal/payment/lib/filters.ts";

const signal = new AbortController().signal;

function observePanelStack() {
  const listeners = new Set<() => void>();
  return {
    listeners,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notify() {
      for (const listener of listeners) listener();
    },
  };
}

test("closing all panels reacts to a committed close while short timers are suspended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel: AssistantModalHost = {
    id: "panel", path: ["panel"], element: {} as HTMLElement, requestAgentClose() {},
  };
  let hosts: AssistantModalHost[] = [panel];
  const updates = observePanelStack();
  const read = () => ({ hosts, activeModal: activeAssistantModal(hosts), confirmationPending: false });
  const closing = closeAssistantPanels(read, signal, updates.subscribe);
  hosts = [];
  updates.notify();
  const result = await Promise.race([closing, new Promise((resolve) => setImmediate(() => resolve("pending")))]);
  assert.deepEqual(result, { closed: 1 });
  assert.equal(updates.listeners.size, 0);
});

test("closing all panels releases its wait when cancelled or blocked by confirmation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel: AssistantModalHost = {
    id: "panel", path: ["panel"], element: {} as HTMLElement, requestAgentClose() {},
  };
  const updates = observePanelStack();
  let confirmationPending = false;
  const read = () => ({ hosts: [panel], activeModal: panel, confirmationPending });
  const controller = new AbortController();
  const cancelled = closeAssistantPanels(read, controller.signal, updates.subscribe);
  controller.abort();
  assert.deepEqual(await cancelled, { closed: 0, reason: "cancelled" });
  assert.equal(updates.listeners.size, 0);

  const blocked = closeAssistantPanels(read, signal, updates.subscribe);
  confirmationPending = true;
  updates.notify();
  confirmationPending = false;
  assert.deepEqual(await blocked, { closed: 0, reason: "confirmation_pending" });
  assert.equal(updates.listeners.size, 0);

  const refused = closeAssistantPanels(read, signal, updates.subscribe);
  t.mock.timers.tick(750);
  assert.deepEqual(await refused, { closed: 0, reason: "panel_stayed_open" });
  assert.equal(updates.listeners.size, 0);
});

test("closing all panels stops waiting when a new panel opens above an unclosed panel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const element = {} as HTMLElement;
  const panel: AssistantModalHost = { id: "panel", path: ["panel"], element, requestAgentClose() {} };
  const newer: AssistantModalHost = {
    id: "newer", path: ["newer"], element,
    requestAgentClose() { assert.fail("A new panel must not be closed by an older request"); },
  };
  const updates = observePanelStack();
  let hosts = [panel];
  const read = () => ({ hosts, activeModal: activeAssistantModal(hosts), confirmationPending: false });
  const closing = closeAssistantPanels(read, signal, updates.subscribe);
  hosts = [panel, newer];
  updates.notify();
  const result = await Promise.race([closing, new Promise((resolve) => setImmediate(() => resolve("pending")))]);
  assert.deepEqual(result, { closed: 0, reason: "panel_changed" });
  assert.equal(updates.listeners.size, 0);
});

test("closing all panels waits for each close and preserves a blocked parent", async () => {
  const element = {} as HTMLElement;
  let confirmationPending = false;
  let dirty = true;
  let hosts: AssistantModalHost[];
  const updates = observePanelStack();
  const parent: AssistantModalHost = {
    id: "parent", path: ["parent"], element,
    requestAgentClose() {
      if (dirty) return "unsaved_form_draft";
      hosts = [];
    },
  };
  const child: AssistantModalHost = {
    id: "child", path: ["parent", "child"], element,
    requestAgentClose() { setTimeout(() => { hosts = [parent]; updates.notify(); }, 0); },
  };
  hosts = [parent, child];
  const stack = () => ({ hosts, activeModal: activeAssistantModal(hosts), confirmationPending });
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 1, reason: "unsaved_form_draft" });
  confirmationPending = true;
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 0, reason: "confirmation_pending" });
  confirmationPending = false;
  dirty = false;
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 1 });
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 0 });
});

test("closing all panels stops before a panel opened during the operation", async () => {
  const element = {} as HTMLElement;
  let hosts: AssistantModalHost[];
  const updates = observePanelStack();
  const newer: AssistantModalHost = {
    id: "newer", path: ["newer"], element,
    requestAgentClose() { assert.fail("A new panel must not be closed by an older request"); },
  };
  hosts = [{
    id: "original", path: ["original"], element,
    requestAgentClose() { setTimeout(() => { hosts = [newer]; updates.notify(); }, 0); },
  }];
  const stack = () => ({ hosts, activeModal: activeAssistantModal(hosts), confirmationPending: false });
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 1, reason: "panel_changed" });
  assert.deepEqual(hosts, [newer]);
});

test("closing all panels stops when the same controlled panel reopens", async () => {
  const element = {} as HTMLElement;
  const updates = observePanelStack();
  const reopened: AssistantModalHost = {
    id: "controlled", path: ["controlled"], element,
    requestAgentClose() { assert.fail("A reopening must not be closed by the previous request"); },
  };
  let hosts: AssistantModalHost[] = [{
    ...reopened,
    requestAgentClose() { setTimeout(() => { hosts = [reopened]; updates.notify(); }, 0); },
  }];
  const stack = () => ({ hosts, activeModal: activeAssistantModal(hosts), confirmationPending: false });
  assert.deepEqual(await closeAssistantPanels(stack, signal, updates.subscribe), { closed: 1, reason: "panel_changed" });
  assert.deepEqual(hosts, [reopened]);
});

test("nested item references cannot cross forms with identical draft state and fields", async () => {
  const opened: string[] = [];
  const target = "x".repeat(350);
  const makeForm = () => {
    const readRevision = createFormDraftRevision();
    const revision = () => readRevision(0, "settings", target);
    const { actions } = formAgent({
      fields: [{ name: "cards", type: "array", props: { fields: [{ name: "label", type: "input" }] } }],
      dirty: false, disabled: false, submitting: false,
      draft: { label: "Settings", revision, read: () => undefined, patch: () => {} },
      compositeControls: new Map([["cards", {
        list: () => ({ total: 1, items: [{ address: "1", position: 1, value: { label: "First" }, editable: true }] }),
        open: (address) => { opened.push(address!); return true; },
      }]]),
    });
    return { actions, revision, readRevision };
  };
  const first = makeForm();
  const second = makeForm();
  const revision = first.revision();
  assert.equal(revision, first.revision());
  assert.ok(z.uuid().safeParse(revision).success);
  assert.notEqual(revision, second.revision());
  const list = await first.actions.listNestedItems!.execute({ field: "cards", draftRevision: revision }, signal);
  const [{ itemRef }] = (list.output as { items: { itemRef: string }[] }).items;
  const input = { field: "cards", draftRevision: revision, itemRef };
  assert.deepEqual(await second.actions.openNestedEditor!.execute(input, signal), {
    status: "unavailable", output: { reason: "draft_changed" },
  });
  assert.deepEqual(await second.actions.openNestedEditor!.execute({ ...input, draftRevision: second.revision() }, signal), {
    status: "unavailable", output: { reason: "nested_target_unavailable" },
  });
  assert.equal((await first.actions.openNestedEditor!.execute(input, signal)).status, "ok");
  assert.deepEqual(opened, ["1"]);
  const updated = first.readRevision(1, "settings", target);
  const regrouped = first.readRevision(1, "other", target);
  const retargeted = first.readRevision(1, "other", "another target");
  assert.equal(new Set([revision, updated, regrouped, retargeted]).size, 4);
});

test("form agent reads and atomically edits nested objects, transformed arrays and trees", async () => {
  let values: any = {
    content: { title: "Old", cards: ["First", "Second"], tree: [{ id: "1", title: "Root", children: [{ id: "1", title: "Child" }] }], secret: "private", show: true, detail: "Visible" },
  };
  let version = 0;
  const fields: any = [{ name: "content", type: "object", props: { fields: [
    { name: "title", type: "input" },
    { name: "secret", type: "password" },
    { name: "show", type: "switch" },
    { name: "detail", type: "input", visibleWhen: { field: "show", operator: "truthy" } },
    { name: "cards", type: "array", props: { fields: [{ name: "text", type: "input" }],
      readItem: (value: string) => ({ text: value }), writeItem: (item: any) => item.text,
      editable: (_item: unknown, _parent: unknown, index: number) => index === 0 } },
    { name: "tree", type: "tree", props: { fields: [{ name: "id", type: "input" }, { name: "children.0.title", type: "input" }, { name: "title", type: "input" }] } },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => String(version), readAll: () => values,
      read: (name) => values[name], patch: (changes) => { for (const [name, value] of changes) values = { ...values, [name]: value }; version++; } },
    compositeControls: new Map([["content", { open: () => true }]]),
  });
  const read = await actions.readNestedValues!.execute({ draftRevision: "0" }, signal);
  for (const [name, action] of Object.entries(actions)) {
    assert.ok(action.description.length <= 400, `${name} exceeds the Service action description limit`);
  }
  const entries = (read.output as any).fields;
  assert.deepEqual(entries.map((entry: any) => entry.path), [
    ["content", "title"], ["content", "show"], ["content", "detail"], ["content", "cards", 0, "text"], ["content", "tree", 0, "title"],
    ["content", "tree", 0, "children", 0, "title"],
  ]);
  const changes = [
    { path: ["content", "title"], value: "New" },
    { path: ["content", "cards", 0, "text"], value: "Updated" },
    { path: ["content", "tree", 0, "children", 0, "title"], value: "Nested" },
  ];
  const denied = await actions.setNestedValues!.execute({ draftRevision: "0", changes: [...changes,
    { path: ["content", "cards", 1, "text"], value: "Denied" }] }, signal);
  assert.equal(denied.status, "unavailable");
  assert.equal(values.content.title, "Old");
  const hidden = await actions.setNestedValues!.execute({ draftRevision: "0", changes: [
    { path: ["content", "detail"], value: "Changed" }, { path: ["content", "show"], value: false },
  ] }, signal);
  assert.equal(hidden.status, "unavailable");
  assert.equal(values.content.detail, "Visible");
  const updated = await actions.setNestedValues!.execute({ draftRevision: "0", changes }, signal);
  assert.equal(updated.status, "ok");
  assert.equal(updated.outcome, "applied_to_draft");
  assert.deepEqual(values.content.cards, ["Updated", "Second"]);
  assert.equal(values.content.tree[0].children[0].title, "Nested");
  assert.equal(values.content.secret, "private");
  assert.equal((await actions.setNestedValues!.execute({ draftRevision: "0", changes }, signal)).status, "unavailable");
});

test("nested drafts clear CMS image selections in a batch without exposing or accepting asset references", async () => {
  const image = { reference: "asset.image", id: "asset-1" };
  let values: Record<string, unknown> = { cards: [{ title: "Laptop", image }, { title: "Desktop", image, gallery: [image] }] };
  const { actions } = formAgent({
    fields: [{ name: "cards", type: "array", props: { fields: [
      { name: "image", type: "cms-asset" }, { name: "gallery", type: "cms-asset", props: { multiple: true } },
    ] } }],
    dirty: false, disabled: false, submitting: false,
    draft: { label: "Cards", revision: () => "current", readAll: () => values, read: (name) => values[name],
      patch: (changes) => { values = { ...values, ...Object.fromEntries(changes) }; } },
    compositeControls: new Map([["cards", { open: () => true }]]),
    readControlAgentValue: (_type, props) => cmsAssetAgentValue(props),
  });
  const read = () => actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  assert.doesNotMatch(JSON.stringify(await read()), /asset-1/);
  const clear = [{ path: ["cards", 0, "image"], value: null }, { path: ["cards", 1, "image"], value: null },
    { path: ["cards", 1, "gallery"], value: [] }];
  assert.equal((await actions.setNestedValues!.execute({ draftRevision: "current", changes: [...clear.slice(0, 2),
    { path: ["cards", 1, "gallery"], value: [image] }] }, signal)).status, "unavailable");
  assert.deepEqual((values.cards as { image: unknown }[]).map((card) => card.image), [image, image]);
  assert.equal((await actions.setNestedValues!.execute({ draftRevision: "current", changes: clear }, signal)).status, "ok");
  assert.deepEqual(values.cards, [{ title: "Laptop", image: null }, { title: "Desktop", image: null, gallery: [] }]);
  const result = await read();
  assert.deepEqual((result.output as { fields: { value?: unknown }[] }).fields.filter((field) =>
    Object.hasOwn(field, "value")).map((field) => field.value), [null, null, []]);
});

test("nested draft tools fill empty objects and page long text and choice options", async () => {
  let values: any = { settings: { empty: null, note: "x".repeat(2047) + "😀" + "z", choice: "v0" } };
  let version = 0;
  const fields: any = [{ name: "settings", type: "object", props: { fields: [
    { name: "empty", type: "object", props: { fields: [{ name: "title", type: "input" }] } },
    { name: "note", type: "textarea" },
    { name: "choice", type: "select", options: Array.from({ length: 25 }, (_, i) => ({ label: `Option ${i}`, value: `v${i}` })) },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => String(version), readAll: () => values,
      read: (name) => values[name], patch: (changes) => { for (const [name, value] of changes) values = { ...values, [name]: value }; version++; } },
    compositeControls: new Map([["settings", { open: () => true }]]),
  });
  const list = await actions.readNestedValues!.execute({ draftRevision: "0" }, signal);
  const entries = (list.output as any).fields;
  assert.equal(entries.find((item: any) => item.path.at(-1) === "note").valueOmitted, "value_too_long");
  assert.equal(entries.find((item: any) => item.path.at(-1) === "choice").optionCount, 25);
  const first = await actions.readNestedFieldValue!.execute({ draftRevision: "0", path: ["settings", "note"] }, signal);
  assert.equal((first.output as any).nextOffset, 2047);
  const second = await actions.readNestedFieldValue!.execute({ draftRevision: "0", path: ["settings", "note"], offset: 2047 }, signal);
  assert.equal((first.output as any).value + (second.output as any).value, values.settings.note);
  const options = await actions.readNestedOptions!.execute({ draftRevision: "0", path: ["settings", "choice"], offset: 20 }, signal);
  assert.equal((options.output as any).options.length, 5);
  const update = await actions.setNestedValues!.execute({ draftRevision: "0", changes: [
    { path: ["settings", "empty", "title"], value: "Created" }, { path: ["settings", "choice"], value: "v24" },
  ] }, signal);
  assert.equal(update.status, "ok");
  assert.deepEqual(values.settings.empty, { title: "Created" });
  assert.equal(values.settings.choice, "v24");
  assert.equal((await actions.readNestedFieldValue!.execute({ draftRevision: "0", path: ["settings", "note"] }, signal)).status, "unavailable");
});

test("a locked tree node does not hide separately editable descendants", async () => {
  const values = { nodes: [{ title: "locked", children: [{ title: "editable" }] }] };
  const fields: any = [{ name: "nodes", type: "tree", props: {
    editable: (item: { title: string }) => item.title !== "locked", fields: [{ name: "title", type: "input" }],
  } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name], patch: () => {} },
    compositeControls: new Map([["nodes", { open: () => true }]]),
  });
  const result = await actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  assert.deepEqual((result.output as any).fields.map((entry: any) => entry.path), [["nodes", 0, "children", 0, "title"]]);
});

test("nested reads skip a field whose schema exceeds the response budget", async () => {
  const values = { settings: { large: "value-0", title: "Next" } };
  const fields: any = [{ name: "settings", type: "object", props: { fields: [
    { name: "large", type: "input", agentInput: z.enum(Array.from({ length: 3000 }, (_, i) => `value-${i}`)) },
    { name: "title", type: "input" },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name], patch: () => {} },
    compositeControls: new Map([["settings", { open: () => true }]]),
  });
  const tooLarge = await actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  assert.deepEqual(tooLarge, { status: "unavailable", output: { reason: "nested_value_too_large", nextOffset: 1 } });
  const next = await actions.readNestedValues!.execute({ draftRevision: "current", offset: 1 }, signal);
  assert.deepEqual((next.output as any).fields.map((field: any) => field.path), [["settings", "title"]]);
});

test("generic form discovery shows an extension picker without help copy and pages options within the tool budget", async () => {
  const fields: any = [
    { name: "section", type: "object", props: { fields: [
      { name: "custom", type: "extension-picker" }, { name: "body", type: "extension-editor" },
    ] } },
    { name: "choice", type: "select", options: [
      { label: "Oversized option", value: "x".repeat(33_000) }, { label: "Continue", value: "small" },
    ] },
  ];
  const values = { section: {} };
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: () => undefined, patch: () => {} },
    compositeControls: new Map([["section", { open: () => true }]]),
    readControlPicker: (type) => type === "extension-picker" ? defineResourcePickerAdapter("extension")
      : type === "extension-editor" ? defineResourcePickerAdapter("editor", "Editor-only picker.", "editor") : undefined,
  });
  const nested = await actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  assert.deepEqual((nested.output as any).fields[0].resourcePicker, {
    kind: "extension", description: "Use this field's mounted resource picker.", fieldTool: "resourceField",
  });
  assert.ok(!(nested.output as any).fields.some((field: any) => field.type === "extension-editor" && field.resourcePicker));
  const request = { field: "choice", draftRevision: "current" };
  assert.deepEqual(await actions.readOptions!.execute({ ...request, draftRevision: "stale" }, signal),
    { status: "unavailable", output: { reason: "draft_changed" } });
  assert.deepEqual(await actions.readOptions!.execute(request, signal),
    { status: "unavailable", output: { reason: "option_too_large", nextOffset: 1 } });
  assert.deepEqual(await actions.readOptions!.execute({ ...request, offset: 1 }, signal),
    { status: "ok", output: { options: [{ label: "Continue", value: "small" }], nextOffset: null } });
});

test("nested batch refuses transformed writes that discard a requested value", async () => {
  let values = { rows: ["original"] };
  const fields: any = [{ name: "rows", type: "array", props: {
    fields: [{ name: "title", type: "input" }, { name: "extra", type: "input" }],
    readItem: (title: string) => ({ title, extra: "derived" }), writeItem: (item: { title: string }) => item.title,
  } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name],
      patch: (changes) => { for (const [name, value] of changes) values = { ...values, [name]: value }; } },
    compositeControls: new Map([["rows", { open: () => true }]]),
  });
  const result = await actions.setNestedValues!.execute({ draftRevision: "current", changes: [
    { path: ["rows", 0, "title"], value: "updated" }, { path: ["rows", 0, "extra"], value: "lost" },
  ] }, signal);
  assert.deepEqual(result, { status: "unavailable", output: { reason: "nested_value_not_retained", path: ["rows", 0, "extra"] } });
  assert.deepEqual(values.rows, ["original"]);
});

test("single codec writes refuse a derived field that cannot be retained by an array transform", async () => {
  let values = { rows: ["original"] };
  let writes = 0;
  const fields: any = [{ name: "rows", type: "array", props: {
    fields: [{ name: "title", type: "input" }, { name: "extra", type: "custom" }],
    readItem: (title: string) => ({ title, extra: "derived" }), writeItem: (item: { title: string }) => item.title,
  } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name],
      patch: (changes) => { writes++; values = { ...values, ...Object.fromEntries(changes) }; } },
    compositeControls: new Map([["rows", { open: () => true }]]),
    readControlAgentCodec: (type) => type === "custom" ? {
      format: "test", description: "A stored string", input: z.string(),
      read: async (value) => String(value), write: async (value) => value,
    } : undefined,
  });
  const path = ["rows", 0, "extra"];
  assert.deepEqual(await actions.setControlValue!.execute({ draftRevision: "current", path, value: "lost" }, signal), {
    status: "unavailable", output: { reason: "nested_value_not_retained", path },
  });
  assert.equal(writes, 0);
});

test("nested inspection does not expose undeclared content inside complex agent values", async () => {
  const values = { settings: { custom: { public: "shown", secret: "private" } } };
  const fields: any = [{ name: "settings", type: "object", props: { fields: [
    { name: "custom", type: "custom", agentInput: z.object({ public: z.string() }) },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name], patch: () => {} },
    compositeControls: new Map([["settings", { open: () => true }]]),
  });
  const result = await actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  const field = (result.output as any).fields[0];
  assert.equal(field.valueOmitted, "non_scalar_value");
  assert.equal("value" in field, false);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("nested batches cannot edit a field made visible by the same batch", async () => {
  let values = { settings: { show: false, detail: "Original" } };
  let revision = 0;
  const fields: any = [{ name: "settings", type: "object", props: { fields: [
    { name: "show", type: "switch" },
    { name: "detail", type: "input", visibleWhen: { field: "show", operator: "truthy" } },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => String(revision), readAll: () => values, read: (name) => values[name],
      patch: (changes) => { for (const [name, value] of changes) values = { ...values, [name]: value }; revision++; } },
    compositeControls: new Map([["settings", { open: () => true }]]),
  });
  const read = await actions.readNestedValues!.execute({ draftRevision: "0" }, signal);
  assert.deepEqual((read.output as any).fields.map((field: any) => field.path), [["settings", "show"]]);
  const result = await actions.setNestedValues!.execute({ draftRevision: "0", changes: [
    { path: ["settings", "show"], value: true }, { path: ["settings", "detail"], value: "Hidden edit" },
  ] }, signal);
  assert.equal(result.status, "unavailable");
  assert.deepEqual(values, { settings: { show: false, detail: "Original" } });
  assert.equal((await actions.setNestedValues!.execute({ draftRevision: "0", changes: [
    { path: ["settings", "show"], value: true },
  ] }, signal)).status, "ok");
  const visible = await actions.readNestedValues!.execute({ draftRevision: "1" }, signal);
  assert.deepEqual((visible.output as any).fields.map((field: any) => field.path), [["settings", "show"], ["settings", "detail"]]);
  assert.equal((await actions.setNestedValues!.execute({ draftRevision: "1", changes: [
    { path: ["settings", "detail"], value: "Allowed edit" },
  ] }, signal)).status, "ok");
  assert.equal(values.settings.detail, "Allowed edit");
});

test("registered control codecs expose their contract and reject stale async writes", async () => {
  let value = { description: "before" };
  let revision = 0;
  let release: (() => void) | undefined;
  const codec = {
    format: "html", description: "A test format", input: z.string().max(100),
    read: async (current: unknown) => String(current),
    write: async (next: string) => { await new Promise<void>((resolve) => { release = resolve; }); return next; },
  };
  const { actions } = formAgent({ fields: [{ name: "description", type: "custom" }], dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => String(revision), readAll: () => value, read: (name) => value[name],
      patch: (changes) => { for (const [name, next] of changes) value = { ...value, [name]: next }; revision++; } },
    readControlAgentCodec: (type) => type === "custom" ? codec : undefined,
  });
  const inspected = await actions.inspect!.execute({}, signal);
  const field = (inspected.output as any).fields[0];
  assert.equal(field.controlValue.format, "html");
  assert.equal(field.controlValue.description, "A test format");
  const read = await actions.readControlValue!.execute({ draftRevision: "0", path: ["description"] }, signal);
  assert.equal(read.output?.value, "before");
  const pending = actions.setControlValue!.execute({ draftRevision: "0", path: ["description"], value: "after" }, signal);
  value = { description: "external" };
  revision++;
  release!();
  assert.deepEqual(await pending, { status: "unavailable", output: { reason: "draft_changed" } });
  assert.equal(value.description, "external");
});

test("registered control codecs edit nested fields without replacing sibling values", async () => {
  let values: any = { section: { body: "before", other: "keep" } };
  let revision = 0;
  const codec = { format: "test", description: "A stored string", input: z.string().max(100),
    read: async (value: unknown) => String(value), write: async (value: string) => value };
  const { actions } = formAgent({ fields: [{ name: "section", type: "object", props: { fields: [{ name: "body", type: "custom" }] } }],
    dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => String(revision), readAll: () => values, read: (name) => values[name],
      patch: (changes) => { for (const [name, value] of changes) values = { ...values, [name]: value }; revision++; } },
    compositeControls: new Map([["section", { open: () => true }]]),
    readControlAgentCodec: (type) => type === "custom" ? codec : undefined,
  });
  const list = await actions.readNestedValues!.execute({ draftRevision: "0" }, signal);
  const field = (list.output as any).fields[0];
  assert.deepEqual(field.path, ["section", "body"]);
  assert.equal(field.controlValue.format, "test");
  assert.equal((await actions.setControlValue!.execute({ draftRevision: "0", path: field.path, value: "after" }, signal)).status, "ok");
  assert.deepEqual(values.section, { body: "after", other: "keep" });
  assert.equal((await actions.readControlValue!.execute({ draftRevision: "1", path: field.path }, signal)).output?.value, "after");
});

test("nested reads report fields in inactive groups", async () => {
  const values = { settings: { title: "Visible", description: "Other group" } };
  const fields: any = [{ name: "settings", type: "object", props: { fields: [
    { type: "tab-group", options: [{ label: "Main", value: "main" }, { label: "Details", value: "details" }] },
    { name: "title", type: "input", group: "main" },
    { name: "description", type: "textarea", group: "details" },
  ] } }];
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false,
    draft: { label: "Test", revision: () => "current", readAll: () => values, read: (name) => values[name], patch: () => {} },
    compositeControls: new Map([["settings", { open: () => true }]]),
  });
  const result = await actions.readNestedValues!.execute({ draftRevision: "current" }, signal);
  assert.equal(result.output?.inactiveGroups, true);
  assert.deepEqual((result.output as any).fields.map((field: any) => field.path), [["settings", "title"]]);
});

test("payment tools preserve source currency and keep provider keys and diagnostics out of results", async () => {
  const scope = { driver: "stripe", account: "acct", mode: "test", status: "failed", created_at: "2026-01-01" };
  const defaults = {
    filters: { ...emptyPaymentFilters, mode: "test" }, page: 2, pageSize: 20, total: 21, status: "ready" as const,
    refreshing: false, applyFilters: () => undefined, openCheckout: () => assert.fail("Only checkouts open the notification panel"),
  };
  const charge = paymentActivityAgent({ ...defaults, kind: "charges", rows: [{
    ...scope, id: "charge", provider_charge_id: "provider-charge", checkout_id: "checkout", amount: 250,
    currency: "JPY", refunded_amount: 50, refund_reserved: 25,
  }] });
  assert.equal(charge.actions.openDetails, undefined);
  assert.equal((await charge.actions.readRecord!.execute({ recordId: "off-page" }, signal)).status, "unavailable");
  assert.deepEqual(await charge.actions.readRecord!.execute({ recordId: "charge" }, signal), { status: "ok", output: {
    id: "charge", driver: "stripe", account: "acct", mode: "test", status: "failed", createdAt: "2026-01-01",
    providerChargeId: "provider-charge", checkoutId: "checkout", amountMinor: 250, currency: "JPY", refundedMinor: 50, reservedMinor: 25,
  } });

  const operation = paymentActivityAgent({ ...defaults, kind: "operations", rows: [{
    ...scope, id: "operation", kind: "refund", object_id: "refund", provider_idempotency_key: "private-key",
    error: "private-diagnostic", retry_until: null,
  }] });
  const result = await operation.actions.readRecord!.execute({ recordId: "operation" }, signal);
  assert.ok(!JSON.stringify(result).includes("private-"));
});

test("payment list filters use the active kind and preserve omitted values", async () => {
  const applied: unknown[] = [];
  const state = {
    kind: "charges" as const, filters: { ...emptyPaymentFilters, mode: "test", account: "acct" }, rows: [],
    page: 2, pageSize: 20, total: 22, status: "ready" as const, refreshing: false,
    applyFilters: (filters: typeof emptyPaymentFilters) => { applied.push(filters); return ""; },
    openCheckout: () => assert.fail("No checkout is visible"),
  };
  const { actions } = paymentActivityAgent(state);
  assert.equal((await actions.setFilters!.execute({ status: "expired" }, signal)).status, "invalid_args");
  assert.equal((await actions.setFilters!.execute({ reconciliation: "needed" }, signal)).status, "invalid_args");
  const requestedFilters = { ...emptyPaymentFilters, account: "acct", id: "charge-1" };
  assert.deepEqual(await actions.setFilters!.execute({ id: " charge-1 ", mode: "all" }, signal), {
    status: "ok", output: { requestedFilters, requestedPage: 1 }, followQuery: "",
  });
  assert.deepEqual(applied, [requestedFilters]);
  for (const status of ["loading", "error", "ready"] as const) {
    const inspected = await paymentActivityAgent({ ...state, status, total: 0 }).actions.inspect!.execute({}, signal);
    assert.deepEqual("output" in inspected && inspected.output, {
      recordType: "payment-charges", surface: "list", status, refreshing: false, page: 2, pageSize: 20,
      filters: state.filters, visibleCount: 0, total: status === "ready" ? 0 : null,
    });
  }
});

test("payment notification snapshots distinguish publication from delivery and reject stale revisions", async () => {
  const revision = crypto.randomUUID();
  const attempt = { status: "dead_letter", attemptCount: 3, maxAttempts: 3, error: "private-diagnostic" };
  const state = {
    checkoutId: "checkout", deliveryId: "target", page: 1, refreshing: false, status: "ready" as const, hasNext: false,
    items: [{
      objectId: "charge", version: 2, eventKey: "payment.charge.paid", createdAt: "2026-01-01",
      publication: { ...attempt, id: "job", key: "payment.publish-event" },
      event: { eventId: "event", status: "completed", deliveries: [
        { ...attempt, id: "other", subscriberKey: "another-subscriber", updatedAt: "2026-01-01" },
        { ...attempt, id: "target", subscriberKey: "receipt", updatedAt: "2026-01-01" },
      ] },
    }],
  };
  const agent = paymentNotificationAgent(state, revision);
  const inspect = await agent.actions.inspect!.execute({}, signal);
  assert.ok(JSON.stringify(inspect).includes('"deliveryCount":2'));
  assert.ok(!JSON.stringify(inspect).includes("private-diagnostic"));
  const read = agent.actions.readDeliveries!;
  assert.deepEqual(await read.execute({ revision, eventIndex: 0, offset: 1, limit: 1 }, signal), { status: "ok", output: {
    revision, eventId: "event", nextOffset: null,
    rows: [{ id: "target", subscriberKey: "receipt", status: "dead_letter", updatedAt: "2026-01-01", attemptCount: 3, maxAttempts: 3, hasError: true }],
  } });
  assert.deepEqual(await read.execute({ revision: crypto.randomUUID(), eventIndex: 0 }, signal),
    { status: "unavailable", output: { reason: "notifications_changed" } });
  assert.deepEqual(await paymentNotificationAgent({ ...state, status: "error" }, revision).actions.readDeliveries!.execute({ revision, eventIndex: 0 }, signal),
    { status: "unavailable", output: { reason: "notifications_not_ready" } });
});

test("record detail tools only open visible rows and read the recorded attempt snapshot", async () => {
  const opened: string[] = [];
  const list = recordListDetailsAgent("queue-job", [{ id: "visible" }], (id) => opened.push(id));
  assert.equal((await list.actions.openDetails!.execute({ recordId: "hidden" }, signal)).status, "unavailable");
  assert.equal(list.actions.openDetails?.readOnly, undefined);
  assert.deepEqual(await list.actions.openDetails!.execute({ recordId: "visible" }, signal), {
    status: "ok", output: { requestedRecordId: "visible" },
  });
  assert.deepEqual(opened, ["visible"]);

  const revision = crypto.randomUUID();
  const state = {
    recordType: "queue-job", recordId: "visible", status: "ready" as const, refreshing: false,
    record: { status: "dead_letter", attemptCount: 3, hasError: true },
    attempts: [
      { id: "a1", status: "failed", startedAt: "2026-01-01T00:00:00Z", finishedAt: null, errorMessage: "private fixture diagnostic" },
      { id: "a2", status: "failed", startedAt: "2026-01-01T00:05:00Z", finishedAt: null, errorMessage: null },
    ],
  };
  const detail = recordDetailsAgent(state, revision);
  const result = await detail.actions.inspect!.execute({}, signal);
  assert.ok("output" in result);
  assert.equal((result.output as { recordedAttempts: number }).recordedAttempts, 2);
  const first = await detail.actions.readAttempts!.execute({ revision, limit: 1 }, signal);
  assert.deepEqual(first, {
    status: "ok", output: {
      recordId: "visible", revision, status: "ready", refreshing: false, nextOffset: 1,
      rows: [{ id: "a1", status: "failed", startedAt: "2026-01-01T00:00:00Z", finishedAt: null, hasError: true }],
    },
  });
  assert.deepEqual(await detail.actions.readAttempts!.execute({ revision: crypto.randomUUID(), offset: 1 }, signal), {
    status: "unavailable", output: { reason: "record_changed" },
  });
  assert.equal(recordDetailsAgent({ ...state, status: "loading" }, revision).actions.readAttempts, undefined);
  const stale = recordDetailsAgent({ ...state, status: "stale" }, revision);
  const cached = await stale.actions.inspect!.execute({}, signal);
  assert.equal((cached.output as { status: string }).status, "stale");
  assert.deepEqual((cached.output as { record: unknown }).record, state.record);
  const last = await stale.actions.readAttempts!.execute({ revision, offset: 1 }, signal);
  assert.deepEqual(last.output, {
    recordId: "visible", revision, status: "stale", refreshing: false, nextOffset: null,
    rows: [{ id: "a2", status: "failed", startedAt: "2026-01-01T00:05:00Z", finishedAt: null, hasError: false }],
  });
  assert.equal(recordDetailsAgent({ ...state, status: "error" }, revision).actions.readAttempts, undefined);
});

test("Data Agent delegates only available filters and pagination to the mounted controls", async () => {
  const requested: unknown[] = [];
  const { actions } = dataAgent({
    filterVisible: false,
    setFilterVisible: (visible) => requested.push(visible),
    pagination: {
      page: 1, totalPages: 3, total: 30,
      onPageChange: (page) => requested.push(page),
      onPageSizeChange: (size) => requested.push(size),
    },
    pageSizes: [10, 20],
  });
  assert.equal((await actions.inspect!.execute({}, signal)).status, "ok");
  assert.equal((await actions.goToPage!.execute({ page: 0 }, signal)).status, "invalid_args");
  assert.equal((await actions.goToPage!.execute({ page: 4 }, signal)).status, "unavailable");
  assert.equal((await actions.setPageSize!.execute({ pageSize: 15 }, signal)).status, "unavailable");
  await actions.setFiltersVisible!.execute({ visible: true }, signal);
  await actions.goToPage!.execute({ page: 3 }, signal);
  await actions.setPageSize!.execute({ pageSize: 20 }, signal);
  assert.deepEqual(requested, [true, 3, 20]);

  const cursor = { page: 1, hasNext: true, onPrevious: () => requested.push("previous"), onNext: () => requested.push("next") };
  const cursorAgent = dataAgent({ cursor });
  assert.equal((await cursorAgent.actions.movePage!.execute({ direction: "previous" }, signal)).status, "unavailable");
  await cursorAgent.actions.movePage!.execute({ direction: "next" }, signal);
  assert.equal(requested.at(-1), "next");
  assert.equal(dataAgent({ cursor: { ...cursor, disabled: true } }).actions.movePage, undefined);
});

test("numbered and cursor pagination reject a lock acquired after tool discovery", async () => {
  let locked = false;
  const isLocked = () => locked;
  const onChange = () => assert.fail("Locked paging must not invoke its callbacks");
  const numbered = { pagination: { total: 30, page: 1, totalPages: 3, isLocked, onPageChange: onChange, onPageSizeChange: onChange }, pageSizes: [10, 20] };
  const cursor = { cursor: { page: 1, hasNext: true, isLocked, onPrevious: onChange, onNext: onChange, onPageSizeChange: onChange }, pageSizes: [10, 20] };
  const beforeNumbered = dataAgent(numbered).actions;
  const beforeCursor = dataAgent(cursor).actions;
  locked = true;
  assert.equal((await beforeNumbered.goToPage!.execute({ page: 2 }, signal)).status, "unavailable");
  assert.equal((await beforeCursor.movePage!.execute({ direction: "next" }, signal)).status, "unavailable");
  for (const [before, state] of [[beforeNumbered, numbered], [beforeCursor, cursor]] as const) {
    assert.equal((await before.setPageSize!.execute({ pageSize: 20 }, signal)).status, "unavailable");
    const { actions } = dataAgent(state);
    assert.deepEqual(Object.keys(actions), ["inspect"]);
    const inspected = (await actions.inspect!.execute({}, signal)).output;
    assert.match(JSON.stringify(inspected), /"disabled":true/);
    assert.match(JSON.stringify(inspected), /"pageSizes":\[\]/);
  }
  locked = false;
  assert.ok(dataAgent(numbered).actions.goToPage);
  assert.ok(dataAgent(cursor).actions.movePage);
});

test("Data Agent discovers current batch actions without running their callbacks", async () => {
  const fail = () => assert.fail("Batch discovery must never invoke a callback");
  const selection = {
    count: 0,
    onClear: fail,
    actions: [
      { key: "delete", label: "Delete selected", variant: "destructive" as const, onClick: fail },
      { key: "paste", label: "Paste", requiresSelection: false, onClick: fail },
    ],
  };
  const menu = dataAgent({ batch: { selection, presentation: "menu" } }).actions.readBatchActions!;
  assert.equal(menu.readOnly, true);
  assert.deepEqual(await menu.execute({ limit: 1 }, signal), {
    status: "ok", output: {
      selectedCount: 0, presentation: "menu", menuDisabled: false,
      actions: [{ key: "delete", label: "Delete selected", disabled: true, requiresSelection: true, destructive: true }],
      clearSelection: { label: "Clear selection", disabled: true }, nextOffset: 1,
    },
  });
  assert.deepEqual(await menu.execute({ offset: 1 }, signal), {
    status: "ok", output: {
      selectedCount: 0, presentation: "menu", menuDisabled: false,
      actions: [{ key: "paste", label: "Paste", disabled: false, requiresSelection: false, destructive: false }],
      clearSelection: { label: "Clear selection", disabled: true }, nextOffset: null,
    },
  });
  const locked = {
    count: 2, actions: selection.actions.map((action) => ({ ...action, disabled: true })),
  };
  for (const presentation of ["menu", "toolbar"] as const) {
    const batch = dataAgent({ batch: { selection: locked, presentation } }).actions.readBatchActions!;
    const result = await batch.execute({}, signal);
    assert.deepEqual(result.output, {
      selectedCount: 2, presentation, menuDisabled: presentation === "menu" ? true : null,
      actions: [
        { key: "delete", label: "Delete selected", disabled: true, requiresSelection: true, destructive: true },
        { key: "paste", label: "Paste", disabled: true, requiresSelection: false, destructive: false },
      ],
      clearSelection: null, nextOffset: null,
    });
  }
  assert.equal(dataAgent({ selectedCount: 2 }).actions.readBatchActions, undefined);
});

test("Data Agent separates applied and draft filters and reads only visible public field errors", async () => {
  const applied = { keyword: "published", status: "all", detail: "", secret: "password", local: "local value" };
  const config = {
    defaultValues: applied,
    fields: [
      { name: "keyword", label: "Keyword", type: "input" },
      { name: "status", label: "Status", type: "select", options: [
        { label: "All", value: "all" },
        { label: "Active", value: "active", disabled: true },
      ] },
      { name: "detail", label: "Detail", type: "input", visibleWhen: (value: typeof applied) => value.status === "active" },
      { name: "secret", label: "Secret", type: "input", props: { inputType: "password" } },
      { name: "local", label: "Local only", type: "input", queryValue: false },
    ],
  } satisfies import("../src/common/data/types.ts").AppDataFilterFormProps<typeof applied>;
  const readDraft = () => ({ ...applied, keyword: "unsent", status: "active", detail: "extra" });
  const inspectedFields: string[] = [];
  const readError = (name: keyof typeof applied) => {
    inspectedFields.push(name);
    return name === "keyword" ? { type: "too_small", message: "Use at least three characters." } : undefined;
  };
  const closed = dataAgent({ filterInspection: readDataFilters(config, false, readDraft, readError) }).actions.readFilters!;
  const opened = dataAgent({ filterInspection: readDataFilters(config, true, readDraft, readError) }).actions.readFilters!;
  assert.equal(closed.readOnly, true);
  const result = await closed.execute({}, signal);
  assert.match(JSON.stringify(result.output), /"appliedValue":"published"/);
  assert.doesNotMatch(JSON.stringify(result.output), /"draftValue"|"error"|"name":"detail"|password|local value/);
  assert.deepEqual(inspectedFields, []);
  const draft = await opened.execute({}, signal);
  assert.match(JSON.stringify(draft.output), /"draftValue":"unsent"/);
  assert.match(JSON.stringify(draft.output), /"draftValue":"extra"/);
  assert.match(JSON.stringify(draft.output), /"label":"Search","type":"submit"/);
  assert.match(JSON.stringify(draft.output), /"error":\{"code":"too_small","message":"Use at least three characters\."\}/);
  assert.equal((await opened.execute({ field: "secret" }, signal)).status, "unavailable");
  assert.deepEqual(inspectedFields, ["keyword", "status", "detail"]);
});

test("filter discovery reports the rendered action states while the panel is open", async () => {
  const dom = new JSDOM(`<div id="filter"><form data-form-submitting="true">
    <button data-form-action="submit" disabled>Search</button>
    <button data-form-action="reset">Reset</button>
    <button data-form-action="details" hidden>Details</button>
  </form></div>`);
  try {
    const panel = dom.window.document.querySelector<HTMLDivElement>("#filter")!;
    for (const button of panel.querySelectorAll("button")) {
      Object.defineProperty(button, "getClientRects", { value: () => ({ length: button.hidden ? 0 : 1 }) });
    }
    const config = {
      defaultValues: { keyword: "" }, fields: [{ name: "keyword" as const, type: "input" as const, label: "Keyword" }],
      actions: [
        { key: "submit", label: "Search", type: "submit" as const },
        { key: "reset", label: "Reset", type: "reset" as const, disabled: () => true },
        { key: "details", label: "Details", type: "button" as const },
      ],
    };
    const opening = readDataFilters(config, true, () => undefined, undefined, () => readMountedFilterState(panel));
    const opened = await opening.execute({}, signal);
    assert.match(JSON.stringify(opened.output), /"submitting":true/);
    assert.match(JSON.stringify(opened.output), /"name":"keyword".*?"disabled":true/);
    assert.deepEqual((opened.output as { actions: unknown }).actions, [
      { key: "submit", label: "Search", type: "submit", disabled: true },
      { key: "reset", label: "Reset", type: "reset", disabled: false },
    ]);
    const loading = await readDataFilters(config, true, () => undefined, undefined,
      () => readMountedFilterState(null)).execute({}, signal);
    assert.deepEqual((loading.output as { actions: unknown }).actions, []);
    const closed = await readDataFilters(config, false, () => undefined, undefined,
      () => assert.fail("A closed panel must use its action configuration")).execute({}, signal);
    assert.match(JSON.stringify(closed.output), /"key":"reset","label":"Reset","type":"reset","disabled":null/);
  } finally {
    dom.window.close();
  }
});

test("Table Agent exposes current keys and delegates selection and sorting without exposing row content", async () => {
  let state: Partial<TableState> = { rowSelection: {}, sorting: [], columnPinning: {} };
  const table = createTable({
    data: Array.from({ length: 100 }, (_, index) => ({ id: `row-${index + 1}`, title: "Private row value" })),
    columns: [{ accessorKey: "title" }],
    getRowId: ({ id }) => id,
    getCoreRowModel: getCoreRowModel(),
    enableRowSelection: (row) => row.id === "row-1",
    state,
    onStateChange: () => {},
    onRowSelectionChange: (update) => {
      state = { ...state, rowSelection: typeof update === "function" ? update(state.rowSelection!) : update };
      table.setOptions((options) => ({ ...options, state }));
    },
    onSortingChange: (update) => {
      state = { ...state, sorting: typeof update === "function" ? update(state.sorting!) : update };
      table.setOptions((options) => ({ ...options, state }));
    },
    renderFallbackValue: null,
  });
  let selectionLocked = false;
  const options = { loading: false, error: false, canSelect: true, canSort: true, isSelectionLocked: () => selectionLocked };
  const { actions } = tableAgent(table, options);
  const inspection = await actions.inspect!.execute({}, signal);
  assert.match(JSON.stringify(inspection), /row-1/);
  assert.doesNotMatch(JSON.stringify(inspection), /Private row value/);
  assert.ok("output" in inspection);
  assert.equal((inspection.output as { nextRowOffset: number }).nextRowOffset, 50);
  const remaining = await actions.inspect!.execute({ rowOffset: 50 }, signal);
  assert.ok("output" in remaining);
  assert.equal((remaining.output as { nextRowOffset: null }).nextRowOffset, null);
  assert.equal((remaining.output as { rowKeys: string[] }).rowKeys.at(-1), "row-100");
  const small = await actions.inspect!.execute({ rowOffset: 50, limit: 1 }, signal);
  assert.ok("output" in small);
  assert.match(JSON.stringify(small.output), /"rowKeys":\["row-51"\]/);
  assert.match(JSON.stringify(small.output), /"nextRowOffset":51/);
  assert.equal((await actions.inspect!.execute({ rowOffset: -1 }, signal)).status, "invalid_args");
  assert.equal((await actions.setRowSelected!.execute({ rowKey: "row-2", selected: true }, signal)).status, "unavailable");
  await actions.setRowSelected!.execute({ rowKey: "row-1", selected: true }, signal);
  await actions.sort!.execute({ columnKey: "title", direction: "desc" }, signal);
  assert.deepEqual(state.rowSelection, { "row-1": true });
  assert.deepEqual(state.sorting, [{ id: "title", desc: true }]);
  selectionLocked = true;
  assert.equal((await actions.setRowSelected!.execute({ rowKey: "row-1", selected: false }, signal)).status, "unavailable");
  const lockedSelection = tableAgent(table, options).actions;
  assert.equal(lockedSelection.setRowSelected, undefined);
  assert.match(JSON.stringify(await lockedSelection.inspect!.execute({}, signal)), /"selectableRowKeys":\[\]/);
  table.setOptions((options) => ({ ...options, enableSorting: false }));
  assert.equal((await actions.sort!.execute({ columnKey: "title", direction: "asc" }, signal)).status, "unavailable");
  const lockedSorting = tableAgent(table, options).actions;
  assert.equal(lockedSorting.sort, undefined);
  assert.match(JSON.stringify(await lockedSorting.inspect!.execute({}, signal)), /"canSort":false,"sort":"desc"/);
  const loading = tableAgent(table, { ...options, loading: true });
  assert.equal(loading.context.visibleRows, 0);
  assert.deepEqual(Object.keys(loading.actions), ["inspect"]);
});

test("long URL row keys work through Agent selection, row content and action discovery", async () => {
  const url = "https://example.test/" + "segment/".repeat(40);
  const reserved = "@row:1";
  const data = [{ id: url }, { id: reserved }];
  let state: Partial<TableState> = { rowSelection: { [url]: true }, columnPinning: {} };
  const table = createTable({
    data,
    columns: [{ accessorKey: "id" }],
    getRowId: ({ id }) => id,
    getCoreRowModel: getCoreRowModel(),
    autoResetPageIndex: false,
    state,
    onStateChange: (updater) => {
      state = typeof updater === "function" ? updater(state as TableState) : updater;
      table.setOptions((options) => ({ ...options, state }));
    },
    renderFallbackValue: null,
  });
  const read = () => tableAgent(table, {
    loading: false, error: false, canSelect: true, canSort: false,
    readCells: (rows) => new Map(rows.map((id) => [id, [{ columnKey: "id", text: id === url ? "Long URL row" : "Other row" }]])),
    readRowActions: (rows) => new Map(rows.map((id) => [id, [{
      kind: "button", columnKey: "actions", label: id === url ? "Recheck" : "Other action", disabled: false,
    }]])),
  }).actions;
  const actions = read();
  const { output } = await actions.inspect!.execute({}, signal) as { output: { rowKeys: string[]; selectedKeys: string[] } };
  const [reference, other] = output.rowKeys;
  assert.ok(reference && reference.length <= 256);
  assert.notEqual(reference, url);
  assert.notEqual(reference, other);
  assert.deepEqual(output.selectedKeys, [reference]);
  assert.match(JSON.stringify(await actions.readRows!.execute({}, signal)), /Long URL row/);
  assert.match(JSON.stringify(await actions.readRowActions!.execute({ rowKeys: [reference] }, signal)), /Recheck/);
  assert.equal((await actions.setRowSelected!.execute({ rowKey: reference, selected: false }, signal)).status, "ok");
  assert.deepEqual(state.rowSelection, {});
  const reopened = await read().inspect!.execute({}, signal) as { output: { rowKeys: string[] } };
  assert.deepEqual(reopened.output.rowKeys, [reference, other]);

  table.setOptions((options) => ({ ...options, data: [data[1]!] }));
  const offPage = await read().readRows!.execute({ rowKeys: [reference] }, signal);
  assert.match(JSON.stringify(offPage), /"unavailableRowKeys":\["@row:/);
  table.setOptions((options) => ({ ...options, data }));
  const returned = await read().inspect!.execute({}, signal) as { output: { rowKeys: string[] } };
  assert.notEqual(returned.output.rowKeys[0], reference);
});

test("Table Agent reads mounted selected content and reports unavailable keys without loading them", async () => {
  const table = createTable({
    data: [{ id: "r1", title: "raw value", hidden: "hidden" }],
    columns: [
      { accessorKey: "title", meta: { label: "Title" } },
      { accessorKey: "hidden" },
      { id: "actions" },
      { id: "notifications", meta: { agentActions: true } },
      { id: "blocked", meta: { agentText: false } },
    ],
    getRowId: ({ id }) => id,
    getCoreRowModel: getCoreRowModel(),
    state: { rowSelection: { r1: true, "other-page": true }, columnVisibility: { hidden: false }, columnPinning: {} },
    onStateChange: () => {},
    renderFallbackValue: null,
  });
  const { actions } = tableAgent(table, {
    loading: false, error: false, canSelect: true, canSort: true,
    readCells(rows, columns) {
      assert.deepEqual(rows, ["r1"]);
      assert.deepEqual(columns, ["title"]);
      return new Map([["r1", [{ columnKey: "title", text: "Rendered title" }]]]);
    },
  });
  assert.deepEqual(await actions.readRows!.execute({}, signal), { status: "ok", output: {
    selectedCount: 2,
    columns: [{ key: "title", label: "Title" }],
    rows: [{ rowKey: "r1", cells: [{ columnKey: "title", text: "Rendered title" }] }],
    unavailableRowKeys: ["other-page"], nextRowOffset: null, nextColumnOffset: null,
  } });
});

test("table text reader uses primary visible rendered cells and skips hidden content and another table", () => {
  const dom = new JSDOM(`<table id="main"><tbody><tr data-agent-row-key="entry">
    <td data-agent-column-key="title">source skipped</td>
    <td data-agent-column-key="private" aria-hidden="true">private</td>
    </tr></tbody></table><table><tbody><tr data-agent-row-key="stranger"><td data-agent-column-key="title">unrelated</td></tr></tbody></table>`);
  try {
    const table = dom.window.document.querySelector<HTMLTableElement>("#main")!;
    const row = table.tBodies[0]!.rows[0]!;
    for (const element of [row, ...row.cells]) Object.defineProperty(element, "getClientRects", { value: () => ({ length: 1 }) });
    Object.defineProperty(row.cells[0]!, "innerText", { value: "Displayed   entry" });
    Object.defineProperty(row.cells[1]!, "innerText", { value: "private" });
    assert.deepEqual([...readTableCells(table, ["entry", "stranger"], ["title", "private"])],
      [["entry", [{ columnKey: "title", text: "Displayed entry" }]]]);
  } finally {
    dom.window.close();
  }
});

test("Table Agent reads row operations by selection and never reports unmounted rows or nested controls", async () => {
  const dom = new JSDOM(`<table id="main"><tbody><tr data-agent-row-key="r1">
    <td data-agent-column-key="title"><a href="/details">Title link</a></td>
    <td data-agent-column-key="actions" data-agent-actions="inline">
      <button data-agent-menu-id="m1">Open action menu</button>
      <button disabled aria-label="Export">Export data</button>
      <a href="/private-url" title="View"></a>
      <div aria-hidden="true"><button title="Hidden"></button></div>
      <table><tbody><tr><td><button title="Nested"></button></td></tr></tbody></table>
    </td>
    <td data-agent-column-key="opt-out" data-agent-actions="off"><button data-agent-menu-id="m1"></button></td>
    </tr></tbody></table>`);
  try {
    const root = dom.window.document.querySelector<HTMLTableElement>("#main")!;
    for (const element of root.querySelectorAll("*")) {
      Object.defineProperty(element, "getClientRects", { value: () => ({ length: 1 }) });
    }
    const table = createTable({
      data: [{ id: "r1" }, { id: "unmounted" }],
      columns: [],
      getRowId: ({ id }) => id,
      state: { rowSelection: { r1: true, unmounted: true, "other-page": true }, columnPinning: {} },
      getCoreRowModel: getCoreRowModel(),
      onStateChange: () => {},
      renderFallbackValue: null,
    });
    const { actions } = tableAgent(table, {
      loading: false, error: false, canSelect: false, canSort: false,
      readRowActions: (keys) => readTableRowActions(root, keys, new Map([["m1", () => [
        { label: "Edit", disabled: false },
        { label: "Delete", disabled: true, menuPath: ["Advanced"] },
      ]]])),
    });
    assert.equal(actions.readRowActions?.readOnly, true);
    assert.deepEqual(await actions.readRowActions!.execute({}, signal), { status: "ok", output: {
      rows: [{ rowKey: "r1", stableRowKey: true, actions: [
        { columnKey: "actions", kind: "menu", label: "Edit", disabled: false },
        { columnKey: "actions", kind: "menu", label: "Delete", disabled: true, menuPath: ["Advanced"] },
        { columnKey: "actions", kind: "button", label: "Export", disabled: true },
        { columnKey: "actions", kind: "link", label: "View", disabled: false },
      ], nextActionOffset: null }],
      unavailableRowKeys: ["unmounted", "other-page"], nextRowOffset: null,
    } });
  } finally {
    dom.window.close();
  }
});

test("Table Agent selects only the exact stable row in a tree", async () => {
  type Item = { id?: string; children?: Item[] };
  const initial: Item[] = [
    { id: "parent", children: [{ id: "child" }] },
    {},
    { id: "duplicate" },
    { id: "duplicate" },
  ];
  let state: Partial<TableState> = { rowSelection: { child: true }, expanded: true, sorting: [], columnPinning: {} };
  const table = createTable({
    data: initial,
    columns: [],
    getRowId: ({ id }, index) => id ?? String(index),
    getSubRows: ({ children }) => children,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    state,
    onStateChange: () => {},
    onRowSelectionChange: (update) => {
      state = { ...state, rowSelection: typeof update === "function" ? update(state.rowSelection!) : update };
      table.setOptions((options) => ({ ...options, state }));
    },
    renderFallbackValue: null,
  });
  const expansion: [string, boolean][] = [];
  let rejectExpansion = false;
  const { actions } = tableAgent(table, {
    loading: false, error: false, canSelect: true, canSort: true, hasStableRowKey: ({ id }) => Boolean(id),
    readCells: (keys) => new Map(keys.map((key) => [key, []])),
    setRowExpanded: async (row, expanded) => {
      expansion.push([row.id, expanded]);
      return !rejectExpansion;
    },
  });
  const inspection = await actions.inspect!.execute({}, signal);
  assert.ok("output" in inspection);
  assert.deepEqual((inspection.output as { selectableRowKeys: string[] }).selectableRowKeys, ["parent", "child"]);
  assert.deepEqual((inspection.output as { expansion: unknown }).expansion, [
    { rowKey: "parent", expanded: true, loading: false },
  ]);
  assert.equal((await actions.setRowExpanded!.execute({ rowKey: "child", expanded: true }, signal)).status, "unavailable");
  assert.equal((await actions.setRowExpanded!.execute({ rowKey: "parent", expanded: false }, signal)).status, "ok");
  rejectExpansion = true;
  assert.equal((await actions.setRowExpanded!.execute({ rowKey: "parent", expanded: true }, signal)).status, "unavailable");
  assert.deepEqual(expansion, [["parent", false], ["parent", true]]);
  assert.equal((await actions.setRowSelected!.execute({ rowKey: "1", selected: true }, signal)).status, "unavailable");
  assert.equal((await actions.setRowSelected!.execute({ rowKey: "duplicate", selected: true }, signal)).status, "unavailable");
  assert.deepEqual((await actions.readRows!.execute({ rowKeys: ["1", "duplicate"] }, signal) as { output: unknown }).output, {
    selectedCount: 1, columns: [], rows: [{ rowKey: "1", stableRowKey: false, cells: [] }],
    unavailableRowKeys: ["duplicate"], nextRowOffset: null, nextColumnOffset: null,
  });
  await actions.setRowSelected!.execute({ rowKey: "parent", selected: true }, signal);
  assert.deepEqual(state.rowSelection, { parent: true, child: true });
  await actions.setRowSelected!.execute({ rowKey: "parent", selected: false }, signal);
  assert.deepEqual(state.rowSelection, { child: true });
  table.setOptions((options) => ({ ...options, enableMultiRowSelection: false }));
  const single = tableAgent(table, { loading: false, error: false, canSelect: true, canSort: true });
  assert.deepEqual(await single.actions.setRowSelected!.execute({ rowKey: "parent", selected: true }, signal), {
    status: "ok",
    outcome: "requested",
    output: { rowKey: "parent", requestedSelected: true, selectionMode: "single" },
  });
  assert.deepEqual(state.rowSelection, { parent: true });
});

test("form inspection pages long nested paths within the browser response budget", async () => {
  const path = Array.from({ length: 18 }, (_, index) => "group" + index + "x".repeat(170));
  const children = Array.from({ length: 20 }, (_, index) => ({
    name: "item" + index, type: "object", props: { fields: [{ name: "label", type: "input" }] },
  }));
  const fields = path.reduceRight<typeof children>(
    (fields, name) => [{ name, type: "object", props: { fields } }], children,
  );
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false });
  let offset: number | null = 0;
  const read: string[] = [];
  while (offset !== null) {
    const result = await actions.inspect!.execute({ fieldPath: path, fieldOffset: offset }, signal);
    assert.equal(result.status, "ok");
    assert.ok(JSON.stringify(result).length < 32_768);
    const { fields: page, nextFieldOffset } = result.output as {
      fields: { name: string; children: { fieldPath: string[] } }[]; nextFieldOffset: number | null;
    };
    assert.ok(page.length > 0);
    assert.ok(nextFieldOffset === null || nextFieldOffset > offset);
    assert.ok(offset > 0 || nextFieldOffset !== null);
    for (const field of page) {
      assert.deepEqual(field.children.fieldPath, [...path, field.name]);
      read.push(field.name);
    }
    offset = nextFieldOffset;
  }
  assert.deepEqual(read, children.map(({ name }) => name));
});

test("form inspection gives sibling objects, arrays, and trees a preview alongside a wide branch", async () => {
  const wideFields = Array.from({ length: 80 }, (_, index) => ({ name: `title${index}`, type: "input" }));
  const fields = [
    { name: "slides", type: "array", props: { fields: wideFields } },
    { name: "appearance", type: "object", props: { fields: [{ name: "heading", type: "input" }] } },
    { name: "menu", type: "tree", props: { fields: [{ name: "label", type: "input" }] } },
  ];
  type Branch = { fieldPath: string[]; fields: { name: string; children?: Branch }[]; nextFieldOffset: number | null };
  for (const prefix of [[], ["section"]] as const) {
    const { actions } = formAgent({
      fields: prefix.length ? [{ name: prefix[0], type: "object", props: { fields } }] : fields,
      dirty: false, disabled: false, submitting: false,
    });
    const inspected = await actions.inspect!.execute({}, signal);
    assert.equal(inspected.status, "ok");
    const top = (inspected.output as Branch).fields;
    const siblings = prefix.length ? top[0]!.children!.fields : top;
    const [slides, appearance, menu] = siblings.map(({ children }) => children!);
    assert.ok(slides!.fields.length > 0 && slides!.nextFieldOffset !== null);
    assert.deepEqual(appearance!.fields.map(({ name }) => name), ["heading"]);
    assert.deepEqual(menu!.fields.map(({ name }) => name), ["label"]);
    const continued = await actions.inspect!.execute({
      fieldPath: slides!.fieldPath, fieldOffset: slides!.nextFieldOffset!,
    }, signal);
    assert.equal(continued.status, "ok");
    assert.equal((continued.output as Branch).fields[0]?.name, wideFields[slides!.nextFieldOffset!]?.name);
  }
});

test("form inspection can guard continuations with the original draft revision", async () => {
  const optional = { name: "appearance", type: "object", props: { fields: [{ name: "heading", type: "input" }] } };
  const rest = Array.from({ length: 12 }, (_, index) => ({ name: `title${index}`, type: "input" }));
  let revision = "draft-before";
  const draft = { label: "Settings", revision: () => revision, read: () => undefined, patch: () => undefined };
  const create = (shown: boolean) => formAgent({
    fields: shown ? [optional, ...rest] : rest, draft, dirty: false, disabled: false, submitting: false,
  }).actions.inspect!;
  type Page = { draftRevision: string; nextFieldOffset: number; fields: { name: string }[] };
  const first = (await create(true).execute({}, signal)).output as Page;
  assert.equal(first.fields[0]?.name, "appearance");
  assert.ok(first.nextFieldOffset);
  const next = { fieldOffset: first.nextFieldOffset, draftRevision: first.draftRevision };
  const unchanged = await create(true).execute(next, signal);
  assert.equal(unchanged.status, "ok");
  assert.equal((unchanged.output as Page).fields[0]?.name, "title9");
  revision = "draft-after";
  const changed = create(false);
  assert.deepEqual(await changed.execute(next, signal), { status: "unavailable", output: { reason: "draft_changed" } });
  assert.deepEqual(await changed.execute({ fieldPath: ["appearance"], draftRevision: first.draftRevision }, signal), {
    status: "unavailable", output: { reason: "draft_changed" },
  });
  const refreshed = (await changed.execute({}, signal)).output as Page;
  assert.equal(refreshed.fields[0]?.name, "title0");
  assert.equal((await changed.execute({ fieldOffset: refreshed.nextFieldOffset, draftRevision: refreshed.draftRevision }, signal)).status, "ok");
  const unversioned = await changed.execute({ fieldOffset: first.nextFieldOffset }, signal);
  assert.equal(unversioned.status, "ok");
  assert.equal((unversioned.output as Page).fields[0]?.name, "title10");
});

test("form inspection returns callable branch paths and identifies continuations outside the tool limit", async () => {
  type FixtureField = { name: string; type: string; props?: { fields: FixtureField[] } };
  const path = Array.from({ length: 33 }, (_, index) => `branch${index}`);
  const fields = path.reduceRight<FixtureField[]>((children, name) => [
    { name, type: "object", props: { fields: children } },
  ], [{ name: "label", type: "input" }]);
  const longName = "x".repeat(201);
  fields.push({ name: longName, type: "object", props: { fields: [{ name: "label", type: "input" }] } });
  const { actions } = formAgent({ fields, dirty: false, disabled: false, submitting: false });
  const read = (fieldPath?: string[]) => actions.inspect!.execute(fieldPath ? { fieldPath } : {}, signal);
  const root = await read();
  const rootFields = (root.output as { fields: Record<string, unknown>[] }).fields;
  assert.deepEqual(rootFields[1], { name: longName, type: "object", canOpenNestedEditor: false, childrenUnavailable: "field_path_limit" });
  const parent = await read(path.slice(0, 31));
  const { fieldPath } = (parent.output as { fields: { children: { fieldPath: string[] } }[] }).fields[0]!.children;
  assert.deepEqual(fieldPath, path.slice(0, 32));
  const deepest = await read(fieldPath);
  assert.equal(deepest.status, "ok");
  const { fields: page } = deepest.output as { fields: Record<string, unknown>[] };
  assert.equal(page[0]?.name, path[32]);
  assert.equal(page[0]?.children, undefined);
  assert.equal(page[0]?.childrenUnavailable, "field_path_limit");
  assert.equal((await read(path)).status, "invalid_args");
});

test("Form Agent exposes visible field metadata and navigation without exposing values or submitting", async () => {
  let currentGroup = "main";
  const form = {
    fields: [
      { name: "title", type: "input", value: "Private draft" },
      { name: "secret", type: "password" },
      { name: "alternateSecret", type: "input", props: { inputType: "password" } },
      { name: "recordToken", type: "hidden" },
    ],
    activeGroup: currentGroup,
    selectableGroups: ["main", "details"],
    setActiveGroup: (group: string) => { currentGroup = group; },
    dirty: true,
    disabled: false,
    submitting: false,
  };
  const { actions } = formAgent(form);
  const inspection = await actions.inspect!.execute({}, signal);
  assert.deepEqual(inspection, {
    status: "ok",
    output: {
      dirty: true, disabled: false, submitting: false, activeGroup: "main", fieldCount: 1,
      fields: [{ name: "title", type: "input" }], selectableGroups: ["main", "details"],
      nextFieldOffset: null, nextGroupOffset: null,
    },
  });
  assert.equal((await actions.selectGroup!.execute({ group: "hidden" }, signal)).status, "unavailable");
  await actions.selectGroup!.execute({ group: "details" }, signal);
  assert.equal(currentGroup, "details");
  assert.deepEqual(Object.keys(formAgent({ ...form, disabled: true }).actions), ["inspect"]);
  const large = formAgent({
    ...form,
    fields: Array.from({ length: 51 }, (_, index) => ({ name: `field-${index}`, type: "input" })),
  });
  const first = await large.actions.inspect!.execute({}, signal);
  assert.ok("output" in first);
  assert.equal((first.output as { nextFieldOffset: number }).nextFieldOffset, 50);
  const last = await large.actions.inspect!.execute({ fieldOffset: 50 }, signal);
  assert.ok("output" in last);
  assert.deepEqual((last.output as { fields: unknown }).fields, [{ name: "field-50", type: "input" }]);
});

test("Component tools have separate names, preserve business actions, and expire when unmounted", async () => {
  const first = new AbortController();
  const second = new AbortController();
  const page = dataAgent({ filterCount: 3 });
  const components = [
    { id: "1", kind: "data" as const, signal: first.signal, read: () => dataAgent({ filterCount: 1 }) },
    { id: "2", kind: "data" as const, signal: second.signal, read: () => dataAgent({ filterCount: 2 }) },
  ];
  const merged = mergeComponentAgents(page, components, "Check the selected site.")!;
  assert.equal(merged.actions.inspect, page.actions.inspect);
  assert.deepEqual(Object.keys(merged.actions), ["inspect", "data.1.inspect", "data.2.inspect"]);
  assert.equal(merged.context.instructions, "Check the selected site.");
  first.abort();
  assert.equal((await merged.actions["data.1.inspect"]!.execute({}, signal)).status, "unavailable");
  assert.equal((await merged.actions["data.2.inspect"]!.execute({}, signal)).status, "ok");
  assert.deepEqual(Object.keys(mergeComponentAgents(page, components, undefined)!.actions), ["inspect", "data.2.inspect"]);
});

test("An in-flight component action loses its result when the component is unmounted", async () => {
  const controller = new AbortController();
  const finish = Promise.withResolvers<void>();
  const agent = mergeComponentAgents(undefined, [{
    id: "1", kind: "data", signal: controller.signal,
    read: () => ({
      context: {},
      actions: {
        inspect: definePageAction({
          readOnly: true,
          description: "Inspect the mounted data.",
          input: z.strictObject({}),
          run: async () => {
            await finish.promise;
            return { status: "ok", output: "obsolete" };
          },
        }),
      },
    }),
  }], undefined)!;
  const pending = agent.actions["data.1.inspect"]!.execute({}, signal);
  controller.abort();
  finish.resolve();
  assert.deepEqual(await pending, { status: "unavailable" });
});

test("the assistant follows the innermost open modal and falls back as modals close", () => {
  const outer: AssistantModalHost = { id: "outer", path: ["outer"] };
  const inner: AssistantModalHost = { id: "inner", path: ["outer", "inner"] };
  const sibling: AssistantModalHost = { id: "sibling", path: ["sibling"] };
  assert.equal(activeAssistantModal([]), undefined);
  assert.equal(activeAssistantModal([outer]), outer);
  assert.equal(activeAssistantModal([inner, outer]), inner);
  assert.equal(activeAssistantModal([outer, inner, sibling]), sibling);
  assert.equal(activeAssistantModal([outer, inner]), inner);
});

test("only the active modal can modify its controls and confirmation allows reads only", () => {
  const page = dataAgent({ filterCount: 3, setFilterVisible: () => assert.fail("Unexpected page change") });
  const components = [
    { id: "root", kind: "data" as const, modalPath: undefined, signal, read: () => page },
    { id: "outer", kind: "data" as const, modalPath: ["outer"], signal, read: () => page },
    { id: "inner", kind: "data" as const, modalPath: ["outer", "inner"], signal, read: () => page },
    { id: "embedded", kind: "data" as const, modalPath: ["outer", "inner", "embedded"], signal, read: () => page },
  ];
  const activePath = ["outer", "inner"];
  const active = mergeComponentAgents(page, components, undefined, { activePath, confirmationPending: false })!;
  assert.deepEqual(Object.keys(active.actions).filter((name) => name.endsWith("setFiltersVisible")), [
    "data.inner.setFiltersVisible", "data.embedded.setFiltersVisible",
  ]);
  assert.equal((active.context.components as unknown[]).length, 4);
  const confirming = mergeComponentAgents(page, components, undefined, { activePath, confirmationPending: true })!;
  assert.deepEqual(Object.keys(confirming.actions), [
    "inspect", "data.root.inspect", "data.outer.inspect", "data.inner.inspect", "data.embedded.inspect",
  ]);
});

test("form draft actions reject stale revisions and inaccessible or invalid values before patching", async () => {
  let revision = "one";
  const patches: unknown[] = [];
  let submits = 0;
  const agent = formAgent({
    fields: [
      { name: "title", type: "input" },
      { name: "details", type: "custom", agentInput: z.strictObject({ count: z.number() }) },
      { name: "otherTab", type: "input", agentHidden: true },
      { name: "private", type: "password", agentInput: z.string() },
      { name: "disabled", type: "input", disabled: true },
      { name: "readonly", type: "input", props: { readOnly: true } },
      { name: "structuredCode", type: "code", props: { structured: true } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: {
      label: "Entry", revision: () => revision, read: () => "initial",
      patch: (changes) => { patches.push(changes); revision = "two"; },
      operation: { name: "saveEntry", description: "Save the entry", affects: "Entry basics", target: {} },
      submit: async () => { submits++; return { status: "ok" }; },
    },
  });
  const inspect = await agent.actions.inspect!.execute({}, signal);
  assert.equal(JSON.stringify(inspect).includes("otherTab"), false);
  assert.equal(JSON.stringify(inspect).includes("private"), false);
  for (const name of ["otherTab", "private", "disabled", "readonly", "structuredCode"]) {
    const result = await agent.actions.setValues!.execute({ draftRevision: "one", values: { title: "Updated", [name]: "No" } }, signal);
    assert.equal(result.status, "unavailable", name);
    assert.deepEqual(patches, []);
  }
  assert.equal((await agent.actions.setValues!.execute({ draftRevision: "one", values: { title: "Updated", details: { count: 4 } } }, signal)).status, "ok");
  assert.deepEqual(patches, [[["title", "Updated"], ["details", { count: 4 }]]]);
  assert.equal((await agent.actions.saveEntry!.execute({ draftRevision: "one" }, signal)).status, "unavailable");
  assert.equal(submits, 0);
  assert.equal((await agent.actions.saveEntry!.execute({ draftRevision: "two" }, signal)).status, "ok");
  assert.equal(submits, 1);
});

test("form draft tools advertise and enforce declared scalar bounds before applying a batch", async () => {
  const patches: unknown[] = [];
  const scalarFields = [
    { name: "text", type: "textarea", props: { minLength: 2, maxLength: 5 } },
    { name: "angle", type: "number", props: { min: 0, max: 360 } },
    { name: "clear", type: "textarea", props: { maxLength: 0 } },
  ];
  const { actions } = formAgent({
    fields: [
      ...scalarFields,
      { name: "slides", type: "array", props: { fields: [
        { name: "nodes", type: "tree", props: { fields: [
          { name: "appearance", type: "object", props: { fields: scalarFields } },
        ] } },
      ] } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: { label: "Nested settings", revision: () => "current", read: () => undefined, patch: (values) => { patches.push(values); } },
  });
  const result = await actions.inspect!.execute({}, signal);
  type InspectedField = { valueSchema?: Record<string, unknown>; children?: { fields: InspectedField[] } };
  const { fields } = result.output as { fields: InspectedField[] };
  assert.equal(fields[0]?.valueSchema?.minLength, 2);
  assert.equal(fields[0]?.valueSchema?.maxLength, 5);
  assert.equal(fields[1]?.valueSchema?.minimum, 0);
  assert.equal(fields[1]?.valueSchema?.maximum, 360);
  assert.equal(fields[2]?.valueSchema?.maxLength, 0);
  const nested = fields[3]?.children?.fields[0]?.children?.fields[0]?.children?.fields;
  assert.deepEqual(nested?.map(({ valueSchema }) => valueSchema), fields.slice(0, 3).map(({ valueSchema }) => valueSchema));
  const set = (values: Record<string, string | number>) => actions.setValues!.execute({ draftRevision: "current", values }, signal);
  for (const values of [{ text: "a" }, { text: "abcdef" }, { text: "valid", angle: -1 }, { angle: 361 }, { clear: "a" }]) {
    assert.equal((await set(values)).status, "unavailable");
  }
  assert.deepEqual(patches, []);
  assert.equal((await set({ text: "valid", angle: 360, clear: "" })).status, "ok");
  assert.deepEqual(patches, [[["text", "valid"], ["angle", 360], ["clear", ""]]]);
});

test("form drafts expose picker colors and accept only supported color formats", async () => {
  const patches: unknown[] = [];
  const colorStart = { name: "colorStart", type: "color-picker" };
  const { actions } = formAgent({
    fields: [
      colorStart,
      { name: "locked", type: "color-picker", props: { readOnly: true } },
      { name: "gradient", type: "object", props: { fields: [colorStart] } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: {
      label: "Theme settings", revision: () => "current", read: (name) => name === "colorStart" ? "#2458b4" : undefined,
      patch: (values) => { patches.push(values); },
    },
  });
  const result = await actions.inspect!.execute({}, signal);
  type InspectedColor = { value?: string; writable: boolean; valueSchema?: unknown; children?: { fields: InspectedColor[] } };
  const fields = (result.output as { fields: InspectedColor[] }).fields;
  assert.equal(fields[0]?.value, "#2458b4");
  assert.equal(fields[0]?.writable, true);
  assert.equal(fields[1]?.writable, false);
  assert.deepEqual(fields[2]?.children?.fields[0]?.valueSchema, fields[0]?.valueSchema);
  const set = (values: Record<string, string>) => actions.setValues!.execute({ draftRevision: "current", values }, signal);
  const gradient = "linear-gradient(90deg, #2458b4 0%, #FFFFFFFF 100%)";
  for (const values of [
    { colorStart: "red" },
    { colorStart: "#12" },
    { colorStart: gradient },
    { colorStart: "#264490", locked: "#ffffff" },
  ]) assert.equal((await set(values)).status, "unavailable");
  assert.deepEqual(patches, []);
  for (const color of ["#264490", "#123456AB", "transparent", ""]) {
    assert.equal((await set({ colorStart: color })).status, "ok");
    assert.deepEqual(patches.at(-1), [["colorStart", color]]);
  }
});

test("form drafts expose nested slider bounds and enforce steps starting at the minimum", async () => {
  const slider = { name: "widthPercent", type: "slider", props: { min: 1, max: 100, step: 1 } };
  const patches: unknown[] = [];
  const { actions } = formAgent({
    fields: [
      slider,
      { name: "offset", type: "slider", props: { min: 0.15, max: 0.45, step: 0.1 } },
      { name: "texts", type: "array", props: { fields: [slider] } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: {
      label: "Banner", revision: () => "current", read: () => 100,
      patch: (values) => { patches.push(values); },
    },
  });
  const result = await actions.inspect!.execute({}, signal);
  type InspectedSlider = { value?: number; writable: boolean; valueSchema?: Record<string, unknown>; children?: { fields: InspectedSlider[] } };
  const { fields } = result.output as { fields: InspectedSlider[] };
  assert.equal(fields[0]?.value, 100);
  assert.equal(fields[0]?.writable, true);
  assert.equal(fields[0]?.valueSchema?.minimum, 1);
  assert.equal(fields[0]?.valueSchema?.maximum, 100);
  assert.deepEqual(fields[2]?.children?.fields[0]?.valueSchema, fields[0]?.valueSchema);
  const set = (values: Record<string, number>) => actions.setValues!.execute({ draftRevision: "current", values }, signal);
  for (const values of [{ widthPercent: 0 }, { widthPercent: 101 }, { widthPercent: 80.5 }, { widthPercent: 80, offset: 0.2 }]) {
    assert.equal((await set(values)).status, "unavailable");
  }
  assert.deepEqual(patches, []);
  assert.equal((await set({ widthPercent: 80, offset: 0.35 })).status, "ok");
  assert.deepEqual(patches, [[["widthPercent", 80], ["offset", 0.35]]]);
});

test("form inspection distinguishes long values from empty fields and short nested previews", async () => {
  const long = "Text ".repeat(409) + "ab🚀" + " Tail".repeat(250);
  let revision = "earlier";
  const { actions } = formAgent({
    fields: [
      { name: "description", type: "textarea" },
      { name: "empty", type: "input" },
      { name: "private", type: "textarea", agentHidden: true },
      { name: "items", type: "array", props: { fields: [
        { name: "description", type: "textarea" }, { name: "score", type: "number" },
      ] } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: { label: "Settings", revision: () => revision, patch: () => {}, read: (name) => name === "empty" ? "" : long },
    compositeControls: new Map([["items", {
      open: () => true,
      list: () => ({ total: 1, items: [{
        address: "1", position: 1, value: { description: long, score: Infinity }, editable: true,
      }] }),
    }]]),
  });
  const inspection = await actions.inspect!.execute({}, signal);
  const { fields } = inspection.output as { fields: Record<string, unknown>[] };
  assert.equal(fields[0]?.valueOmitted, "value_too_long");
  assert.equal(fields[0]?.value, undefined);
  assert.equal(fields[1]?.value, "");
  assert.equal(fields[1]?.valueOmitted, undefined);
  for (const [name, action] of Object.entries(actions)) {
    assert.ok(action.description.length <= 400, `${name} description must fit the browser tool callback`);
  }
  const readValue = (field: string, draftRevision: string, offset?: number) =>
    actions.readFieldValue!.execute({ field, draftRevision, ...(offset === undefined ? {} : { offset }) }, signal);
  let offset: number | null = 0;
  let read = "";
  while (offset !== null) {
    const result = await readValue("description", revision, offset);
    assert.equal(result.status, "ok");
    const part = result.output as { value: string; nextOffset: number | null };
    assert.ok(part.nextOffset === null || part.nextOffset > offset);
    assert.ok(part.value.length <= 2048);
    assert.doesNotMatch(part.value, /[\uD800-\uDBFF]$/);
    read += part.value;
    offset = part.nextOffset;
  }
  assert.equal(read, long);
  assert.equal((await readValue("private", revision)).status, "unavailable");
  revision = "current";
  assert.deepEqual(await readValue("description", "earlier", 2048), {
    status: "unavailable", output: { reason: "draft_changed" },
  });
  const listed = await actions.listNestedItems!.execute({ field: "items", draftRevision: "current" }, signal);
  const { items } = listed.output as { items: { preview: unknown[] }[] };
  assert.deepEqual(items[0]?.preview, [{ field: "description", value: long.slice(0, 120), truncated: true }]);
});

test("a deep tree listing only advertises references its follow-up actions can accept", async () => {
  const field = "menu";
  let draftRevision = "draft";
  const ref = (address: string) => `${JSON.stringify([draftRevision, field])}:${address}`;
  const parent = "1.".repeat(591) + "1";
  const boundaryParent = "1.".repeat(2991) + "1";
  const opened: (string | undefined)[] = [];
  const { actions } = formAgent({
    fields: [{ name: field, type: "tree", props: { fields: [{ name: "label", type: "input" }] } }],
    dirty: false, disabled: false, submitting: false,
    draft: { label: "Menu", revision: () => draftRevision, read: () => undefined, patch: () => {} },
    compositeControls: new Map([[field, {
      list: (address) => ({
        total: 1, items: [{ address: `${address}.1`, position: 1, editable: true, childCount: 1, value: { label: "Child" } }],
      }),
      open: (address) => { opened.push(address); return true; },
    }]]),
  });
  const list = (parentRef: string) => actions.listNestedItems!.execute({ field, draftRevision, parentRef }, signal);
  const branch = await list(ref(parent));
  assert.equal(branch.status, "ok");
  const child = (branch.output as { items: { itemRef: string }[] }).items[0]!.itemRef;
  assert.equal(child, ref(`${parent}.1`));
  assert.equal((await list(child)).status, "ok");
  assert.equal((await actions.openNestedEditor!.execute({ field, draftRevision, itemRef: child }, signal)).status, "ok");
  assert.deepEqual(opened, [`${parent}.1`]);
  const boundary = await list(ref(boundaryParent));
  assert.equal(boundary.status, "ok");
  assert.deepEqual((boundary.output as { items: unknown[] }).items, [{
    position: 1, editable: false, childCount: 1, itemRefUnavailable: "item_ref_limit", preview: [{ field: "label", value: "Child" }],
  }]);
  draftRevision = "replacement";
  assert.deepEqual(await actions.openNestedEditor!.execute({ field, draftRevision: "draft", itemRef: child }, signal), {
    status: "unavailable", output: { reason: "draft_changed" },
  });
  assert.deepEqual(await actions.openNestedEditor!.execute({ field, draftRevision, itemRef: child }, signal), {
    status: "unavailable", output: { reason: "nested_target_unavailable" },
  });
  assert.deepEqual(opened, [`${parent}.1`]);
});

test("form inspection discovers unopened composite fields and opens only current item references", async () => {
  let revision = "section-1";
  let blocked = false;
  const opened: unknown[] = [];
  const nodeFields = [
    { name: "label", type: "input" },
    { name: "secret", type: "input", agentHidden: true },
    { name: "password", type: "password" },
    { name: "conditional", type: "input", visibleWhen: { field: "show", operator: "truthy" } },
  ];
  const page = formAgent({
    fields: [
      { name: "cards", type: "array", props: { fields: [
        { name: "title", type: "input" },
        { name: "texts", type: "array", props: { fields: [
          { name: "text", type: "textarea" },
          { name: "token", type: "input", agentHidden: true },
        ] } },
        { name: "options", type: "object", props: { fields: [
          { name: "nodes", type: "tree", props: { fields: nodeFields } },
        ] } },
      ] } },
      { name: "tree", type: "tree", props: { fields: nodeFields } },
      { name: "details", type: "object", props: { fields: [{ name: "description", type: "input" }] } },
    ],
    dirty: false, disabled: false, submitting: false,
    draft: {
      label: "Theme settings", revision: () => revision, read: () => undefined, patch: () => {},
      beforeWrite: () => blocked ? "draft_target_removed" : undefined,
    },
    compositeControls: new Map([
      ["cards", {
        open: (address) => { opened.push(["cards", address]); return true; },
        list: (_parent, offset, limit) => ({
          total: 1,
          items: offset === 0 && limit ? [{
            address: "1", position: 1, value: { title: "Slide", texts: [{ text: "Premium Widget Collection", token: "private" }] },
            editable: true,
          }] : [],
        }),
      }],
      ["tree", {
        open: (address) => { opened.push(["tree", address]); return true; },
        list: (parent, offset, limit) => ({
          total: 1,
          items: offset === 0 && limit ? [{
            address: parent ? `${parent}.1` : "1", position: 1, editable: true, childCount: parent ? 0 : 1,
            value: { label: "Menu", conditional: "off", secret: "hidden", password: "hidden" },
          }] : [],
        }),
      }],
      ["details", { open: () => { opened.push(["details"]); return true; } }],
    ]),
  });
  const inspect = await page.actions.inspect!.execute({}, signal);
  assert.equal(inspect.status, "ok");
  const data = inspect.output as {
    fields: { name: string; itemCount?: number; children: { fields: unknown[] } }[];
  };
  assert.equal(data.fields[0]?.itemCount, 1);
  assert.match(JSON.stringify(data.fields[0]), /"name":"options".*"name":"nodes".*"name":"label"/);
  assert.doesNotMatch(JSON.stringify(data), /"secret"|"password"/);
  assert.equal((await page.actions.inspect!.execute({ fieldPath: ["cards", "options", "nodes"] }, signal)).status, "ok");

  const list = (field: string, parentRef?: string) => page.actions.listNestedItems!.execute({
    field, draftRevision: revision, ...(parentRef ? { parentRef } : {}),
  }, signal);
  const cards = (await list("cards")).output as { items: { preview: unknown[] }[] };
  assert.deepEqual(cards.items[0]!.preview, [
    { field: "title", value: "Slide" },
    { field: "texts.1.text", value: "Premium Widget Collection" },
  ]);
  const root = (await list("tree")).output as { items: { itemRef: string }[] };
  const children = (await list("tree", root.items[0]!.itemRef)).output as {
    items: { itemRef: string; preview: unknown[] }[];
  };
  const item = children.items[0]!;
  assert.deepEqual(item.preview, [{ field: "label", value: "Menu" }]);
  const open = (field: string, itemRef?: string) => page.actions.openNestedEditor!.execute({
    field, draftRevision: revision, ...(itemRef ? { itemRef } : {}),
  }, signal);
  assert.equal((await open("cards", item.itemRef)).status, "unavailable");
  assert.equal((await open("tree")).status, "unavailable");
  blocked = true;
  assert.equal((await open("tree", item.itemRef)).status, "unavailable");
  blocked = false;
  assert.equal((await open("tree", item.itemRef)).status, "ok");
  assert.equal((await open("details")).status, "ok");
  revision = "section-2";
  assert.equal((await open("tree", item.itemRef)).status, "unavailable");
  assert.deepEqual(opened, [["tree", "1.1"], ["details"]]);
});
