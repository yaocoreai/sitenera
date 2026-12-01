import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { createTable, getCoreRowModel } from "@tanstack/react-table";
import { HttpError } from "../src/api/http/error.ts";
import type { AssistantBrowserToolRequest, AssistantJsonObject, AssistantPageToolRequest } from "../src/api/modules/ai.ts";
import { createPageToolHandler, readAssistantBrowserTool, readAssistantPageSnapshot } from "../src/features/admin/assistant/browser-tool-result.ts";
import { defineClosingPageAction, definePageAction, loadPageAgent, type PageAgentRegistration } from "../src/common/agent/runtime.ts";
import { readDataFilters } from "../src/common/data/data-filter-agent.ts";
import { uuidReferenceQueryValue } from "../src/common/data/filter-query-value.ts";
import { tableAgent } from "../src/common/table/agent.ts";
import type { AppDataFilterFormProps } from "../src/common/data/types.ts";
import { mergeComponentAgents, readComponentAgentAction, type ComponentAgent } from "../src/common/agent/components.ts";
import { createOperationJournal } from "../src/common/agent/operations.ts";
import { createUserInteractions, deliverUserInteractionReceipt } from "../src/features/admin/assistant/user-interaction.ts";

const page = { pageId: "cms-modules-entries", feature: "cms.entries", guideSlug: "cms-entries", siteId: "site", moduleId: "module" };

function event(request: AssistantPageToolRequest): AssistantBrowserToolRequest {
  return { type: "client-tool", name: "context", callId: crypto.randomUUID(), request, expiresAt: Date.now() + 5_000 };
}

test("user interactions return decisions or submitted text and never return a secret", async (t) => {
  const interactions = createUserInteractions();
  t.after(interactions.clear);
  const signal = new AbortController().signal;
  const request = (args: Record<string, string>) => interactions.actions.requestUserInteraction.execute(args, signal);
  const read = (interactionId: string) => interactions.actions.readUserInteraction.execute({ interactionId }, signal);
  assert.equal((await request({ kind: "verify_password", message: "Custom prompt" })).status, "invalid_args");
  const verify = await request({ kind: "verify_password" });
  assert.equal(verify.status, "awaiting_confirmation");
  const verificationId = interactions.getSnapshot()!.id;
  assert.equal((await read(verificationId)).status, "awaiting_confirmation");
  assert.equal((await request({ kind: "confirm", message: "Verify this step?" })).status, "unavailable");
  const verificationSignal = interactions.getSnapshot()!.signal;
  interactions.complete(verificationId, "fixture-secret");
  assert.equal(verificationSignal.aborted, true);
  assert.deepEqual((await read(verificationId)).output, { interactionId: verificationId, status: "verified", verified: true });
  await request({ kind: "text", message: "Enter a draft title" });
  const textId = interactions.getSnapshot()!.id;
  interactions.complete(textId, "   ");
  assert.equal((await read(textId)).status, "awaiting_confirmation");
  interactions.complete(textId, "Draft title");
  assert.deepEqual((await read(textId)).output, { interactionId: textId, status: "submitted", content: "Draft title" });
  await request({ kind: "confirm", message: "Confirm this step?" });
  const confirmId = interactions.getSnapshot()!.id;
  interactions.cancel(confirmId);
  interactions.complete(confirmId);
  assert.deepEqual((await read(confirmId)).output, { interactionId: confirmId, status: "cancelled" });
  await request({ kind: "verify_password" });
  const pendingVerification = interactions.getSnapshot()!;
  interactions.clear();
  assert.equal(pendingVerification.signal.aborted, true);
  assert.equal(interactions.getSnapshot(), undefined);
  interactions.complete(pendingVerification.id);
  assert.equal((await read(pendingVerification.id)).status, "unavailable");
  assert.equal((await read(verificationId)).status, "unavailable");
});

test("a late interaction response expires even when its timer has not run", async (t) => {
  const interactions = createUserInteractions();
  t.after(interactions.clear);
  const signal = new AbortController().signal;
  const start = Date.now();
  const clock = t.mock.method(Date, "now", () => start);
  await interactions.actions.requestUserInteraction.execute({ kind: "confirm", message: "Confirm?" }, signal);
  const request = interactions.getSnapshot()!;
  clock.mock.mockImplementation(() => start + 120_000);
  interactions.complete(request.id);
  const receipt = await interactions.waitForReceipt(request.id, signal);
  assert.deepEqual(receipt.output, { interactionId: request.id, status: "expired" });
  assert.equal(request.signal.aborted, true);
});

test("an unanswered interaction closes at two minutes and returns an expired receipt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const interactions = createUserInteractions();
  t.after(interactions.clear);
  const signal = new AbortController().signal;
  await interactions.actions.requestUserInteraction.execute({ kind: "text", message: "Enter a title" }, signal);
  const request = interactions.getSnapshot()!;
  assert.equal(request.expiresAt - Date.now(), 120_000);
  const receipt = interactions.waitForReceipt(request.id, signal);
  t.mock.timers.tick(119_999);
  assert.equal(interactions.getSnapshot(), request);
  t.mock.timers.tick(1);
  assert.equal(interactions.getSnapshot(), undefined);
  assert.equal(request.signal.aborted, true);
  assert.deepEqual(await receipt, { status: "ok", output: { interactionId: request.id, status: "expired" } });
});

test("chat waits for submitted content and closes its dialog when stopped", async (t) => {
  const interactions = createUserInteractions();
  t.after(interactions.clear);
  const controller = new AbortController();
  const request = () => interactions.actions.requestUserInteraction.execute({ kind: "text", message: "Enter a title" }, controller.signal);
  const opened = await request();
  assert.equal(opened.status, "awaiting_confirmation");
  const textId = interactions.getSnapshot()!.id;
  const receipt = interactions.waitForReceipt(textId, controller.signal);
  const pending = Symbol("pending");
  assert.equal(await Promise.race([receipt, Promise.resolve(pending)]), pending);
  interactions.complete(textId, "New title");
  assert.deepEqual(await receipt, { status: "ok", output: { interactionId: textId, status: "submitted", content: "New title" } });

  await request();
  const second = interactions.getSnapshot()!;
  const cancelled = interactions.waitForReceipt(second.id, controller.signal);
  controller.abort();
  assert.deepEqual(await cancelled, { status: "ok", output: { interactionId: second.id, status: "cancelled" } });
  assert.equal(second.signal.aborted, true);
  assert.equal(interactions.getSnapshot(), undefined);
});

test("interaction delivery retries the same receipt only after a transient failure", async () => {
  const receipt = { callId: crypto.randomUUID(), kind: "context", status: "ok", page,
    output: { interactionId: crypto.randomUUID(), status: "submitted", content: "Draft title" } } as const;
  const signal = new AbortController().signal;
  const expires = Date.now() + 5_000;
  let attempts = 0;
  assert.deepEqual(await deliverUserInteractionReceipt(receipt, expires, signal, async (submitted) => {
    assert.equal(submitted, receipt);
    if (++attempts === 1) throw new HttpError("Connection lost", { kind: "network" });
    return { accepted: true };
  }), { accepted: true });
  assert.equal(attempts, 2);

  attempts = 0;
  const denied = async () => {
    attempts++;
    throw new HttpError("Forbidden", { status: 403 });
  };
  assert.equal(await deliverUserInteractionReceipt(receipt, expires, signal, denied), undefined);
  assert.equal(await deliverUserInteractionReceipt(receipt, Date.now(), signal, denied), undefined);
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(await deliverUserInteractionReceipt(receipt, expires, stopped.signal, denied), undefined);
  assert.equal(attempts, 1);
});

test("a per-call cancellation reaches a running action without invalidating the page scope", async () => {
  const signal = new AbortController().signal;
  const request = new AbortController();
  const location = { key: "entries", page, signal };
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => { finish = resolve; });
  let writes = 0;
  const edit = definePageAction({
    description: "Edit a draft after it is ready", effect: "draft", input: z.strictObject({}),
    run: async (_args, actionSignal) => {
      await ready;
      if (actionSignal.aborted) return { status: "unavailable" };
      writes++;
      return { status: "ok" };
    },
  });
  const registration: PageAgentRegistration = {
    signal, read: () => ({ context: {}, actions: { edit } }),
  };
  const handle = createPageToolHandler(location, () => location, () => registration, signal, true);
  const { scope } = await handle(event({ op: "read" }));
  const execute = () => event({ op: "execute", scope: scope!, action: "edit", args: {} });
  const pending = handle(execute(), request.signal);
  request.abort();
  finish();
  assert.equal((await pending).status, "unavailable");
  assert.equal(writes, 0);
  assert.equal((await handle(execute(), request.signal)).status, "unavailable");
  assert.equal((await handle(execute())).status, "ok");
  assert.equal(writes, 1);
});

test("scoped component dispatch reads only targets and batches listed read-only tools", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  let discovery = 0;
  const directReads: string[] = [];
  const actions = {
    "data.1.inspect": definePageAction({
      title: "Data state", description: "Read filters", readOnly: true, input: z.strictObject({}),
      output: z.strictObject({ value: z.string() }),
      run: () => ({ status: "ok", output: { value: "filter" } }),
    }),
    "table.2.inspect": definePageAction({
      description: "Read table", readOnly: true, input: z.strictObject({}),
      run: () => ({ status: "ok", output: { selected: ["row"] } }),
    }),
    "table.2.sort": definePageAction({
      description: "Sort table", interfaceOnly: true, input: z.strictObject({}),
      run: () => { throw new Error("A batch must not run a mutation"); },
    }),
  };
  const registration: PageAgentRegistration = {
    signal,
    read: () => { discovery++; return { context: {}, actions }; },
    readAction: (_page, name) => {
      directReads.push(name);
      return actions[name as keyof typeof actions];
    },
  };
  const handler = createPageToolHandler(location, () => location, () => registration, signal, true);
  const { scope, actions: found } = await handler(event({ op: "read" }));
  assert.equal(found?.["data.1.inspect"]?.effect, "read");
  assert.equal(found?.["data.1.inspect"]?.title, "Data state");
  assert.equal(found?.["data.1.inspect"]?.outputSchema?.type, "object");
  const execute = (action: string, args: Record<string, never> | { calls: { action: string; args: Record<string, never> }[] }) =>
    handler(event({ op: "execute", scope: scope!, action, args }));
  assert.equal((await execute("data.1.inspect", {})).status, "ok");
  assert.equal(discovery, 1);
  assert.deepEqual(directReads, ["data.1.inspect"]);
  assert.deepEqual((await execute("readActions", { calls: [
    { action: "data.1.inspect", args: {} }, { action: "table.2.inspect", args: {} },
  ] })).output, { results: [
    { action: "data.1.inspect", status: "ok", output: { value: "filter" } },
    { action: "table.2.inspect", status: "ok", output: { selected: ["row"] } },
  ] });
  assert.equal(discovery, 1);
  assert.equal((await execute("readActions", { calls: [{ action: "table.2.sort", args: {} }] })).status, "unavailable");
});

test("changing a discovered read-only action to a mutation requires rediscovery", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const browserInput = z.strictObject({});
  let writes = 0;
  let actions = { apply: definePageAction({
    description: "Read the selected row", input: browserInput, readOnly: true, run: () => ({ status: "ok" }),
  }) };
  const registration: PageAgentRegistration = {
    signal, read: () => ({ context: {}, actions }), readAction: () => actions.apply,
  };
  const handle = createPageToolHandler(location, () => location, () => registration, signal, true);
  const { scope } = await handle(event({ op: "read" }));
  const call = () => handle(event({ op: "execute", scope: scope!, action: "apply", args: {} }));
  actions = { apply: definePageAction({
    description: "Apply to the selected row", input: browserInput, effect: "commit",
    run: () => { writes++; return { status: "ok" }; },
  }) };
  assert.equal((await call()).output?.reason, "action_contract_changed");
  assert.equal(writes, 0);
  await handle(event({ op: "read" }));
  assert.equal((await call()).status, "ok");
  assert.equal(writes, 1);
});

test("an oversized batched read preserves other results", async () => {
  const signal = new AbortController().signal;
  const escaped = "\u0000".repeat(256);
  const location = {
    key: "entries", signal,
    page: { ...page, siteId: escaped, moduleId: escaped, view: escaped.slice(0, 128), locale: escaped.slice(0, 128) },
  };
  const actions = {
    large: definePageAction({
      description: "Read many rows", readOnly: true, input: z.strictObject({}),
      run: () => ({ status: "ok", output: { text: "x".repeat(28_500) } }),
    }),
    filters: definePageAction({
      description: "Read applied filters", readOnly: true, input: z.strictObject({}),
      run: () => ({ status: "ok", output: { applied: {} } }),
    }),
  };
  const registration: PageAgentRegistration = {
    signal, read: () => ({ context: {}, actions }), readAction: (_page, name) => actions[name as keyof typeof actions],
  };
  const handle = createPageToolHandler(location, () => location, () => registration, signal, true);
  const { scope } = await handle(event({ op: "read" }));
  const result = await handle(event({ op: "execute", scope: scope!, action: "readActions", args: {
    calls: [{ action: "large", args: {} }, { action: "filters", args: {} }],
  } }));
  assert.equal(result.status, "ok");
  assert.ok(JSON.stringify(result).length <= 32_768);
  assert.deepEqual(result.output, { results: [
    { action: "large", status: "unavailable", output: { reason: "batch_item_output_too_large" } },
    { action: "filters", status: "ok", output: { applied: {} } },
  ] });
});

test("a delayed batch cannot return the previous query after navigation is requested", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  let finishRead!: () => void;
  const canFinish = new Promise<void>((resolve) => { finishRead = resolve; });
  const actions = {
    filters: definePageAction({
      description: "Read applied filters", readOnly: true, input: z.strictObject({}),
      run: async () => { await canFinish; return { status: "ok", output: { applied: {} } }; },
    }),
    switchQuery: definePageAction({
      description: "Change the query", interfaceOnly: true, input: z.strictObject({}),
      run: () => ({ status: "ok", followQuery: "?filter=active" }),
    }),
  };
  const registration: PageAgentRegistration = {
    signal, read: () => ({ context: {}, actions }), readAction: (_page, name) => actions[name as keyof typeof actions],
  };
  const handle = createPageToolHandler(location, () => location, () => registration, signal, true);
  const { scope } = await handle(event({ op: "read" }));
  const pending = handle(event({ op: "execute", scope: scope!, action: "readActions", args: { calls: [{ action: "filters", args: {} }] } }));
  assert.equal((await handle(event({ op: "execute", scope: scope!, action: "switchQuery", args: {} }))).status, "ok");
  finishRead();
  assert.deepEqual((await pending).output, { reason: "page_navigation_pending" });
});

test("filter and table reads remain available across transport-sized pages", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const id = "00000000-0000-4000-8000-000000000001";
  const reference = "module.categories";
  const applied = { parent: { id, reference, label: "Private detail" } };
  const config: AppDataFilterFormProps<Record<string, unknown>> = {
    defaultValues: applied,
    fields: [
      { name: "parent", label: "Parent entry", type: "cms-module", queryValue: uuidReferenceQueryValue(reference) },
      ...Array.from({ length: 10 }, (_, i) => ({
        name: `field:${i}`, label: `CMS field ${i}`, type: "select" as const,
        options: Array.from({ length: 10 }, (_, j) => ({ label: "L".repeat(150) + j, value: "V".repeat(200) + j })),
      })),
    ],
  };
  const rowKeys = Array.from({ length: 10 }, (_, i) => `row-${i}`);
  const table = createTable({
    data: rowKeys.map((id) => ({ id })),
    getRowId: (row) => row.id,
    columns: Array.from({ length: 8 }, (_, i) => ({ id: `column-${i}`, header: `Column ${i}` })),
    getCoreRowModel: getCoreRowModel(),
    state: { rowSelection: {}, columnPinning: {} },
    onStateChange: () => {},
    renderFallbackValue: null,
  });
  const registration: PageAgentRegistration = {
    signal,
    read: () => ({ context: {}, actions: {
      ...tableAgent(table, {
        loading: false, error: false, canSelect: false, canSort: false,
        readCells: (rows, columns) => new Map(rows.map((key) => [key, columns.map((columnKey) => ({ columnKey, text: "\\".repeat(220) }))])),
      }).actions,
      readFilters: readDataFilters(config, false, () => undefined),
    } }),
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, false);
  const { scope } = await tool(event({ op: "read" }));
  const execute = (action: string, args: Record<string, string | number | string[]>) =>
    tool(event({ op: "execute", scope: scope!, action, args }));
  type FilterOutput = {
    fields: { name: string; appliedValue?: unknown; draftValue?: unknown; options: { value: string }[]; nextOptionOffset: number | null }[];
    nextOffset: number | null;
  };
  const filters = await execute("readFilters", {});
  assert.equal(filters.status, "ok");
  const first = filters.output as FilterOutput;
  assert.deepEqual(first.fields[0]?.appliedValue, { id, reference });
  const choice = first.fields.find(({ name }) => name === "field:0")!;
  assert.ok(choice.nextOptionOffset);
  const remaining = await execute("readFilters", { field: choice.name, optionOffset: choice.nextOptionOffset });
  assert.equal(remaining.status, "ok");
  assert.deepEqual([...choice.options, ...(remaining.output as FilterOutput).fields[0]!.options].map(({ value }) => value),
    Array.from({ length: 10 }, (_, i) => "V".repeat(200) + i));
  let offset = 0;
  const inspected = [];
  while (offset < rowKeys.length) {
    const rows = await execute("readRows", { rowKeys, rowOffset: offset });
    assert.equal(rows.status, "ok");
    const output = rows.output as { rows: { rowKey: string }[]; nextRowOffset: number | null };
    assert.ok(output.nextRowOffset === null || output.nextRowOffset > offset);
    inspected.push(...output.rows.map(({ rowKey }) => rowKey));
    offset = output.nextRowOffset ?? rowKeys.length;
  }
  assert.deepEqual(inspected, rowKeys);
});

test("table inspect pages lists of long row keys within the browser transport limit", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const keys = Array.from({ length: 50 }, (_, index) => `https://example.test/${"segment/".repeat(28)}${index}`);
  const table = createTable({
    data: keys.map((id) => ({ id })),
    getRowId: ({ id }) => id,
    columns: [{ accessorKey: "id" }],
    getCoreRowModel: getCoreRowModel(),
    state: { rowSelection: Object.fromEntries(keys.map((id) => [id, true])), columnPinning: {} },
    onStateChange: () => {},
    renderFallbackValue: null,
  });
  const registration = { signal, read: () => tableAgent(table, {
    loading: false, error: false, canSelect: true, canSort: false,
  }) };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, false);
  const { scope } = await tool(event({ op: "read" }));
  function inspect(rowOffset: number, selectedOffset: number) {
    return tool(event({ op: "execute", action: "inspect", scope: scope!, args: { rowOffset, selectedOffset } }));
  }
  const inspected: string[] = [];
  const selected: string[] = [];
  let rowOffset = 0;
  let selectedOffset = 0;
  while (rowOffset < keys.length || selectedOffset < keys.length) {
    const result = await inspect(rowOffset, selectedOffset);
    assert.equal(result.status, "ok");
    const output = result.output as {
      rowKeys: string[]; selectableRowKeys: string[]; selectedKeys: string[];
      nextRowOffset: number | null; nextSelectedOffset: number | null;
    };
    assert.deepEqual(output.selectableRowKeys, output.rowKeys);
    assert.ok(output.nextRowOffset === null || output.nextRowOffset > rowOffset);
    assert.ok(output.nextSelectedOffset === null || output.nextSelectedOffset > selectedOffset);
    inspected.push(...output.rowKeys);
    selected.push(...output.selectedKeys);
    rowOffset = output.nextRowOffset ?? keys.length;
    selectedOffset = output.nextSelectedOffset ?? keys.length;
  }
  assert.deepEqual(inspected, keys);
  assert.deepEqual(selected, keys);
});

test("asset operation receipts with many long keys remain readable through the browser bridge", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const journal = createOperationJournal();
  const receipt = journal.start({ name: "registerAndApply", description: "Register assets", target: {}, affects: "Assets" });
  const resources = Array.from({ length: 20 }, (_, index) => ({
    id: `storage/${"segment/".repeat(235)}${index}`,
    resolvedId: `asset-${index}`,
    outcome: "ready",
    registration: "registered",
  }));
  const result = { outcome: "saved" as const, data: { applied: true, registered: resources.length, resources } };
  receipt.report(result);
  const initial = receipt.output(result);
  assert.ok(typeof initial.data?.nextResourceOffset === "number");
  assert.ok(JSON.stringify(initial).length < 32768);
  const registration = { signal, read: () => ({ context: {}, actions: { readOperation: journal.lookup } }) };
  const handle = createPageToolHandler(location, () => location, () => registration, signal, false);
  const { scope } = await handle(event({ op: "read" }));
  const observed: unknown[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const part = await handle(event({ op: "execute", scope: scope!, action: "readOperation", args: {
      operationId: initial.operationId, resourceOffset: offset,
    } }));
    assert.equal(part.status, "ok");
    const output = part.output as { data: { applied: boolean; resources: unknown[]; nextResourceOffset: number | null } };
    assert.equal(output.data.applied, true);
    assert.ok(output.data.nextResourceOffset === null || output.data.nextResourceOffset > offset);
    observed.push(...output.data.resources);
    offset = output.data.nextResourceOffset;
  }
  assert.deepEqual(observed, resources);
});

test("page and selection reads reject a new navigation with unchanged page metadata", () => {
  const previous = new AbortController();
  const original = { key: "entries", page, signal: previous.signal };
  const current = { ...original, key: "filtered-entries", signal: new AbortController().signal };
  const read = { type: "client-tool", name: "page", callId: "page" } as const;
  assert.deepEqual(readAssistantBrowserTool(read, original, current, null), {
    callId: "page", kind: "page", status: "page_changed", page,
  });
  previous.abort();
  const selection = { type: "client-tool", name: "selection", callId: "selection" } as const;
  assert.deepEqual(readAssistantBrowserTool(selection, original, { ...current, key: original.key }, () => {
    assert.fail("Selection must be read from the original navigation");
  }), { callId: "selection", kind: "selection", status: "page_changed", page });
});

test("page actions expose schemas, validate arguments and execute against current page state", async () => {
  const lifetime = new AbortController();
  const location = { key: "entries", page, signal: lifetime.signal };
  const panel: string[] = [];
  let selected = ["first"];
  const registration: PageAgentRegistration = {
    signal: lifetime.signal,
    read: () => ({
      context: { selected },
      actions: {
        open: definePageAction({
          interfaceOnly: true,
          description: "Open the selected entry.",
          input: z.strictObject({ entryId: z.string() }),
          run: ({ entryId }) => {
            if (!selected.includes(entryId)) return { status: "unavailable" };
            panel.push(entryId);
            return { status: "ok", output: entryId };
          },
        }),
        inspect: definePageAction({
          readOnly: true,
          description: "Inspect the current selection.",
          input: z.strictObject({}),
          run: () => ({ status: "ok", output: selected }),
        }),
      },
    }),
  };
  const started: string[] = [];
  const tool = createPageToolHandler(location, () => location, () => registration, lifetime.signal, true, (_, effect) => started.push(effect));
  const discovered = await tool(event({ op: "read" }));
  assert.deepEqual(discovered.context, { selected: ["first"] });
  assert.equal(discovered.actions?.open?.description, "Open the selected entry.");
  assert.deepEqual(discovered.actions?.open?.inputSchema.required, ["entryId"]);
  assert.equal(discovered.actions?.open?.readOnly, false);
  assert.equal("execute" in discovered.actions!.open!, false);
  const execute = { op: "execute", scope: discovered.scope!, action: "open" } as const;
  assert.equal((await tool(event({ ...execute, args: { entryId: 1 } }))).status, "invalid_args");
  assert.deepEqual(started, []);
  selected = ["second"];
  assert.equal((await tool(event({ ...execute, args: { entryId: "first" } }))).status, "unavailable");
  assert.equal((await tool(event({ ...execute, args: { entryId: "second" } }))).output, "second");
  assert.deepEqual((await tool(event({ ...execute, action: "inspect", args: {} }))).output, ["second"]);
  assert.deepEqual(started, ["interface", "interface", "read"]);
  assert.deepEqual(panel, ["second"]);
});

test("page action scopes expire on navigation or remount and are withheld during reply retry", async () => {
  const lifetime = new AbortController();
  let location = { key: "entries", page, signal: lifetime.signal };
  let calls = 0;
  const registration: PageAgentRegistration = {
    signal: lifetime.signal,
    read: () => ({ context: {}, actions: {
      open: definePageAction({
        description: "Open the editor.",
        input: z.strictObject({}),
        run: () => { calls++; return { status: "ok" }; },
      }),
    } }),
  };
  let mounted = registration;
  const tool = createPageToolHandler(location, () => location, () => mounted, lifetime.signal, true);
  const retry = createPageToolHandler(location, () => location, () => mounted, lifetime.signal, false);
  const read = await tool(event({ op: "read" }));
  const execute = event({ op: "execute", scope: read.scope!, action: "open", args: {} });
  const retryRead = await retry(event({ op: "read" }));
  assert.equal(retryRead.scope, undefined);
  assert.deepEqual(retryRead.actions, {});
  assert.equal((await retry(execute)).status, "invalid_args");
  assert.equal((await tool({ ...execute, expiresAt: Date.now() - 1 })).status, "unavailable");
  mounted = { ...registration };
  const stale = await tool(execute);
  assert.equal(stale.status, "page_changed");
  assert.deepEqual(stale.output, { reason: "action_scope_changed" });
  const refreshed = await tool(event({ op: "read" }));
  assert.notEqual(refreshed.scope, read.scope);
  const staleAfterRefresh = await tool(execute);
  assert.equal(staleAfterRefresh.status, "page_changed");
  assert.deepEqual(staleAfterRefresh.output, { reason: "action_scope_changed" });
  location = { ...location, key: "other-site" };
  assert.equal((await tool(execute)).status, "page_changed");
  assert.equal(calls, 0);
});

test("a retry can inspect multiple current components concurrently but cannot change the page", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const ready = Promise.withResolvers<void>();
  const readonly = definePageAction({
    readOnly: true,
    description: "Inspect the current component.",
    input: z.strictObject({}),
    run: async () => { await ready.promise; return { status: "ok" }; },
  });
  const mutation = definePageAction({
    description: "Change the page.",
    input: z.strictObject({}),
    run: () => assert.fail("A retry must not mutate the page"),
  });
  let actions = { inspect: readonly, change: mutation };
  const registration: PageAgentRegistration = { signal, read: () => ({ context: {}, actions }) };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, false);
  const discovered = await tool(event({ op: "read" }));
  assert.deepEqual(Object.keys(discovered.actions!), ["inspect"]);
  assert.equal(discovered.actions?.inspect?.readOnly, true);
  assert.ok(discovered.scope);
  const execute = { op: "execute", scope: discovered.scope, args: {} } as const;
  const first = tool(event({ ...execute, action: "inspect" }));
  const second = tool(event({ ...execute, action: "inspect" }));
  assert.equal((await tool(event({ ...execute, action: "change" }))).status, "unavailable");
  ready.resolve();
  assert.deepEqual((await Promise.all([first, second])).map(({ status }) => status), ["ok", "ok"]);

  actions = { ...actions, inspect: mutation };
  assert.equal((await tool(event({ ...execute, action: "inspect" }))).status, "unavailable");
  assert.equal((await tool(event({ op: "read" }))).scope, undefined);
});

test("an in-flight page action loses its scope when the user navigates away", async () => {
  const lifetime = new AbortController();
  const chat = new AbortController();
  const original = { key: "entries", page, signal: lifetime.signal };
  let location = original;
  const started = Promise.withResolvers<AbortSignal>();
  const allowReturn = Promise.withResolvers<void>();
  const registration: PageAgentRegistration = {
    signal: lifetime.signal,
    read: () => ({ context: {}, actions: {
      open: definePageAction({
        description: "Open the editor asynchronously.",
        input: z.strictObject({}),
        run: async (_args, signal) => {
          started.resolve(signal);
          await allowReturn.promise;
          signal.throwIfAborted();
          return { status: "ok" };
        },
      }),
    } }),
  };
  const tool = createPageToolHandler(original, () => location, () => registration, chat.signal, true);
  const read = await tool(event({ op: "read" }));
  const pending = tool(event({ op: "execute", scope: read.scope!, action: "open", args: {} }));
  const signal = await started.promise;
  location = { key: "another-module", page: { ...page, moduleId: "other" }, signal: new AbortController().signal };
  lifetime.abort();
  assert.equal(signal.aborted, true);
  allowReturn.resolve();
  assert.deepEqual((await pending).page, location.page);
  assert.equal((await pending).status, "page_changed");
});

for (const targetSearch of ["?from=2026-02-01&to=2026-02-07", ""]) test(`same-page query navigation renews read-only scope for ${targetSearch || "an empty query"}`, async () => {
  const originalLife = new AbortController();
  const original = {
    key: "reports",
    page,
    signal: originalLife.signal,
    navigation: { identity: "report-site-en", search: "?from=2026-01-01&to=2026-01-07", revision: 1 },
  };
  let location = original;
  let calls = 0;

  const registration: PageAgentRegistration = {
    signal: new AbortController().signal,
    read: () => ({ context: {}, actions: {
      dates: definePageAction({
        description: "Change the report dates.",
        input: z.strictObject({}),
        run: async () => {
          calls++;
          return { status: "ok", followQuery: targetSearch };
        },
      }),
      inspect: definePageAction({
        readOnly: true,
        description: "Read the current report dates.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", output: location.navigation.search }),
      }),
    } }),
  };
  const chat = new AbortController();
  const tool = createPageToolHandler(original, () => location, () => registration, chat.signal, true);
  const first = await tool(event({ op: "read" }));
  const execute = { op: "execute", action: "dates", scope: first.scope!, args: {} } as const;
  const mutation = tool(event(execute));
  assert.equal(tool.getVerifiedLocation(), undefined);
  location = {
    ...original,
    key: "new-report",
    signal: new AbortController().signal,
    navigation: { ...original.navigation, revision: 2, search: targetSearch },
  };
  originalLife.abort();
  const outcome = await mutation;
  assert.equal(outcome.status, "ok");
  assert.equal("followQuery" in outcome, false);
  const selectionRequest = { type: "client-tool", name: "selection", callId: "selection" } as const;
  assert.equal(readAssistantBrowserTool(selectionRequest, original, location, null).status, "page_changed");
  const selection = { entryIds: ["current"], selectedCount: 1 };
  assert.deepEqual(tool.readPageOrSelection(selectionRequest, () => selection), {
    callId: "selection", kind: "selection", status: "ok", page, selection,
  });
  assert.equal(tool.readPageOrSelection({ ...selectionRequest, expiresAt: Date.now() - 1 }, () => {
    assert.fail("An expired browser request must not read the selection");
  }).status, "unavailable");
  assert.equal((await tool(event(execute))).status, "invalid_args");
  const fresh = await tool(event({ op: "read" }));
  assert.notEqual(fresh.scope, first.scope);
  assert.deepEqual(Object.keys(fresh.actions!), ["inspect"]);
  assert.equal((await tool(event({ ...execute, scope: fresh.scope! }))).status, "unavailable");
  const verified = await tool(event({ ...execute, action: "inspect", scope: fresh.scope! }));
  assert.equal(verified.output, targetSearch);
  const destination = tool.getVerifiedLocation();
  assert.equal(destination, location);
  const retry = createPageToolHandler(destination!, () => location, () => registration, new AbortController().signal, false);
  const retryRead = await retry(event({ op: "read" }));
  assert.notEqual(retryRead.scope, fresh.scope);
  assert.deepEqual(Object.keys(retryRead.actions!), ["inspect"]);
  assert.equal((await retry(event({ ...execute, scope: retryRead.scope! }))).status, "unavailable");
  assert.equal((await retry(event({ ...execute, action: "inspect", scope: retryRead.scope! }))).output, targetSearch);
  location = { ...location, key: "other", navigation: { ...location.navigation, revision: 3 } };
  assert.equal((await tool(event({ op: "read" }))).status, "page_changed");
  assert.equal(tool.readPageOrSelection(selectionRequest, null).status, "page_changed");
  assert.equal((await retry(event({ op: "read" }))).status, "page_changed");
  assert.equal(calls, 1);
});

test("a follow-up report read rejects unmatched, cross-site and intervening navigations", async () => {
  const target = "?from=2026-02-01&to=2026-02-07";
  for (const navigation of [
    { identity: "same-site", search: "?from=2026-03-01&to=2026-03-07", revision: 2 },
    { identity: "different-site", search: target, revision: 2 },
    { identity: "same-site", search: target, revision: 3 },
  ]) {
    const life = new AbortController();
    const original = { key: "initial", page, signal: life.signal, navigation: { identity: "same-site", search: "", revision: 1 } };
    let location = original;
    const registration: PageAgentRegistration = {
      signal: life.signal,
      read: () => ({ context: {}, actions: { dates: definePageAction({
        description: "Change the report dates.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", followQuery: target }),
      }) } }),
    };
    const tool = createPageToolHandler(original, () => location, () => registration, new AbortController().signal, true);
    const first = await tool(event({ op: "read" }));
    assert.equal((await tool(event({ op: "execute", action: "dates", scope: first.scope!, args: {} }))).status, "ok");
    const pending = await tool(event({ op: "read" }));
    assert.equal(pending.status, "unavailable");
    assert.deepEqual(pending.output, { reason: "page_navigation_pending" });
    assert.equal(pending.context, undefined);
    const pageRequest = { type: "client-tool", name: "page", callId: "page" } as const;
    assert.equal(tool.readPageOrSelection(pageRequest, null).status, "unavailable");
    assert.equal((await tool(event({ op: "execute", action: "dates", scope: first.scope!, args: {} }))).status, "unavailable");
    location = { key: "navigated", page, signal: new AbortController().signal, navigation };
    life.abort();
    assert.equal(tool.getVerifiedLocation(), undefined);
    assert.equal((await tool(event({ op: "read" }))).status, "page_changed");
    assert.equal(tool.readPageOrSelection(pageRequest, null).status, "page_changed");
  }
});

test("a delayed read cannot return the previous query or panel's result", async () => {
  for (const transition of ["pending", "query", "panel"] as const) {
    const life = new AbortController();
    const original = { key: "original", page, signal: life.signal, navigation: { identity: "same-page", search: "", revision: 1 } };
    let location = original;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let registration: PageAgentRegistration = {
      signal: life.signal,
      read: () => ({ context: {}, actions: {
        inspect: definePageAction({
          readOnly: true,
          description: "Inspect the report.",
          input: z.strictObject({}),
          run: async () => {
            started.resolve();
            await finish.promise;
            return { status: "ok", output: "previous data" };
          },
        }),
        dates: definePageAction({
          description: "Change the report dates.",
          input: z.strictObject({}),
          run: () => ({ status: "ok", followQuery: "?from=2026-02-01" }),
        }),
      } }),
    };
    const tool = createPageToolHandler(original, () => location, () => registration, new AbortController().signal, true);
    const { scope } = await tool(event({ op: "read" }));
    const delayed = tool(event({ op: "execute", action: "inspect", scope: scope!, args: {} }));
    await started.promise;
    if (transition !== "panel") {
      assert.equal((await tool(event({ op: "execute", action: "dates", scope: scope!, args: {} }))).status, "ok");
    }
    if (transition === "pending") {
      finish.resolve();
      const result = await delayed;
      assert.equal(result.status, "unavailable");
      assert.deepEqual(result.output, { reason: "page_navigation_pending" });
      continue;
    }
    if (transition === "query") {
      location = {
        ...original, key: "verified", signal: new AbortController().signal,
        navigation: { ...original.navigation, search: "?from=2026-02-01", revision: 2 },
      };
      life.abort();
    }
    registration = {
      signal: new AbortController().signal,
      read: () => ({ context: { surface: transition }, actions: {} }),
    };
    finish.resolve();
    const result = await delayed;
    assert.equal(result.status, "page_changed");
    assert.deepEqual(result.output, transition === "panel" ? { reason: "action_scope_changed" } : undefined);
    const fresh = await tool(event({ op: "read" }));
    assert.deepEqual(fresh.context, { surface: transition });
    assert.notEqual(fresh.scope, scope);
  }
});

test("a recorded operation receipt survives its own modal closing without keeping old actions alive", async () => {
  const pageSignal = new AbortController().signal;
  const modal = new AbortController();
  const location = { key: "entries", page, signal: pageSignal };
  const journal = createOperationJournal();
  let calls = 0;
  let registration: PageAgentRegistration;
  const component: ComponentAgent = {
    id: "batch", kind: "form", signal: modal.signal, modalPath: ["batch"],
    read: () => ({
      context: {},
      actions: {
        save: definePageAction({
          description: "Save the batch.", input: z.strictObject({}),
          run: async () => {
            calls++;
            const receipt = journal.start({ name: "save", description: "Save the batch.", target: { count: 2 }, affects: "Entries" });
            const result = { outcome: "saved" as const };
            receipt.report(result);
            modal.abort();
            registration = { signal: pageSignal, read: () => ({ context: {}, actions: { readOperation: journal.lookup } }) };
            return { status: "ok", output: receipt.output(result) };
          },
        }),
      },
    }),
  };
  registration = {
    signal: pageSignal,
    read: () => mergeComponentAgents(undefined, [component], undefined, { activePath: ["batch"], confirmationPending: false }),
  };
  const tool = createPageToolHandler(location, () => location, () => registration, pageSignal, true);
  const read = await tool(event({ op: "read" }));
  const execute = { op: "execute", scope: read.scope!, action: "form.batch.save", args: {} } as const;
  const saved = await tool(event(execute));
  assert.equal(saved.status, "ok");
  assert.equal((saved.output as { outcome: string }).outcome, "saved");
  assert.equal((await tool(event(execute))).status, "page_changed");
  const after = await tool(event({ op: "read" }));
  const observed = await tool(event({ op: "execute", scope: after.scope!, action: "readOperation", args: {} }));
  assert.deepEqual(observed.output, saved.output);
  assert.equal(calls, 1);
});

for (const scenario of ["ok", "mismatch", "unavailable", "root", "replaced-form"]) test(`picker confirmation in ${scenario} scope`, async () => {
  const root = scenario === "root";
  const status = root ? "ok" : scenario === "replaced-form" ? "unavailable" : scenario;
  const formPath = root ? {} : { formPath: "buttons.1" };
  const fieldPath = root ? {} : { fieldPath: "buttons.1" };
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const modal = new AbortController();
  const expected = { id: "about", reference: "module.page" };
  const value = JSON.stringify({ reference: "module.page", id: status === "mismatch" ? "contact" : "about" });
  const split = 12;
  const targetForm = "form.button.";
  const listeners = new Set<() => void>();
  let reads = 0;
  const parent: PageAgentRegistration = {
    signal,
    read: () => ({
      context: {
        ...(!root ? { activeModal: { id: "button", path: [scenario === "unavailable" ? "unrelated" : "button"] } } : {}),
        components: [
          { kind: "form", id: "other", ...fieldPath },
          ...(scenario === "replaced-form" ? [] : [{ kind: "form", id: "button", ...fieldPath }]),
        ],
      },
      actions: {
        [targetForm + "inspect"]: definePageAction({
          readOnly: true, description: "Read parent form.", input: z.strictObject({}),
          run: () => ({ status: "ok", output: { draftRevision: "new" } }),
        }),
        [targetForm + "readControlValue"]: definePageAction({
          readOnly: true, description: "Read the stored link.",
          input: z.strictObject({ path: z.tuple([z.literal("link")]), draftRevision: z.literal("new"), offset: z.union([z.literal(0), z.literal(split)]) }),
          run: ({ offset }) => {
            reads++;
            return { status: "ok", output: {
              value: offset ? value.slice(offset) : value.slice(0, split), format: "json", nextOffset: offset ? null : split,
            } };
          },
        }),
      },
    }),
  };
  const picker: ComponentAgent = {
    id: "pages", kind: "picker", signal: modal.signal, modalPath: root ? ["picker"] : ["button", "picker"],
    read: () => ({
      context: {},
      actions: { apply: defineClosingPageAction({
        description: "Apply picker selection.", input: z.strictObject({}),
        run: () => {
          setTimeout(() => {
            modal.abort();
            mounted = parent;
            for (const listener of listeners) listener();
          }, 0);
          return { status: "ok", output: { requestedCount: 1 }, readBackControl: { formId: "button", ...formPath, field: "link", expected } };
        },
      }) },
    }),
  };
  let mounted: PageAgentRegistration = {
    signal,
    read: () => mergeComponentAgents({
      context: { activeModal: { id: "picker", path: picker.modalPath! } }, actions: {},
    }, [picker], undefined, { activePath: picker.modalPath }),
  };
  const tool = createPageToolHandler(location, () => location, () => mounted, signal, true, undefined, undefined, (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const { scope } = await tool(event({ op: "read" }));
  const execute = event({ op: "execute", scope: scope!, action: "picker.pages.apply", args: {} });
  const applied = await tool(execute);
  assert.equal(applied.status, "ok");
  assert.notEqual(applied.scope, scope);
  assert.equal(Boolean(applied.actions?.[targetForm + "readControlValue"]), scenario !== "unavailable");
  assert.deepEqual(applied.output, {
    receipt: { requestedCount: 1 },
    draftReadBack: status === "unavailable" ? { status, reason: scenario === "replaced-form" ? "parent_control_unavailable" : "parent_scope_pending" }
      : { status, ...formPath, draftRevision: "new", value: { value, format: "json", nextOffset: null } },
  });
  assert.equal(reads, status === "unavailable" ? 0 : 2);
  assert.equal((await tool(execute)).status, "page_changed");
  assert.equal(listeners.size, 0);
});

test("action discovery describes caller inputs before Zod applies defaults", async () => {
  const action = definePageAction({
    description: "Open an entry in the requested mode.",
    input: z.strictObject({ mode: z.enum(["preview", "edit"]).default("preview") }),
    run: ({ mode }) => ({ status: "ok", output: mode }),
  });
  assert.deepEqual(action.inputSchema.required ?? [], []);
  assert.deepEqual(await action.execute({}, new AbortController().signal), { status: "ok", output: "preview" });
});


test("page snapshots and live tools keep route information when page data fails or exceeds the transport limit", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  let text = "initial";
  let broken = false;
  const registration: PageAgentRegistration = {
    signal,
    read: () => {
      if (broken) throw new Error("Page is not ready");
      return { context: { text }, actions: {} };
    },
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, true);
  assert.deepEqual(readAssistantPageSnapshot(page, registration).pageContext, { text });
  const before = await tool(event({ op: "read" }));
  assert.ok(before.scope);
  text = "x".repeat(40_000);
  assert.equal(readAssistantPageSnapshot(page, registration).pageContext, undefined);
  const large = await tool(event({ op: "read" }));
  assert.deepEqual(large.page, page);
  assert.deepEqual(large.actions, {});
  assert.equal(large.scope, undefined);
  assert.deepEqual(large.output, { reason: "page_context_too_large" });
  assert.equal((await tool(event({ op: "execute", scope: before.scope, action: "open", args: {} }))).status, "invalid_args");
  broken = true;
  assert.equal(readAssistantPageSnapshot(page, registration).pageContext, undefined);
  const missing = await tool(event({ op: "read" }));
  assert.deepEqual(missing.page, page);
  assert.deepEqual(missing.actions, {});
});

test("question snapshots preserve page state without merging live actions", () => {
  const lifetime = new AbortController();
  let actionReads = 0;
  const selection = { entryIds: ["entry-1"], selectedCount: 1 };
  const primary = { context: { view: "list" }, selection, actions: {} };
  const component: ComponentAgent = {
    id: "1",
    kind: "table",
    signal: lifetime.signal,
    read: () => ({
      context: { rows: 12 },
      get actions() {
        actionReads++;
        return {};
      },
    }),
  };
  const registration: PageAgentRegistration = {
    signal: lifetime.signal,
    read: () => mergeComponentAgents(primary, [component], "Page instructions"),
    readSnapshot: () => mergeComponentAgents(primary, [component], "Page instructions", undefined, false),
  };
  assert.deepEqual(readAssistantPageSnapshot(page, registration), {
    selection,
    pageContext: { view: "list", instructions: "Page instructions", components: [{ id: "1", kind: "table", rows: 12 }] },
  });
  assert.equal(actionReads, 0);
  assert.deepEqual(registration.read(page)?.context, readAssistantPageSnapshot(page, registration).pageContext);
  assert.equal(actionReads, 1);
  lifetime.abort();
  assert.equal(readAssistantPageSnapshot(page, registration).pageContext, undefined);
});

test("a large live action catalog pages actual table tools without granting unseen or old actions", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const table = createTable({
    data: [{ id: "row" }],
    getRowId: (row) => row.id,
    columns: [{ accessorKey: "id" }],
    getCoreRowModel: getCoreRowModel(),
    state: { rowSelection: {}, columnPinning: {}, sorting: [] },
    onStateChange: () => {},
    renderFallbackValue: null,
  });
  let confirmationPending = false;
  const activeModal = { id: "nested", path: ["editor", "nested"] };
  const scopes = Array.from({ length: 18 }, () => new AbortController());
  const components: ComponentAgent[] = scopes.map((lifetime, i) => ({
    id: String(i + 1),
    kind: "table",
    signal: lifetime.signal,
    read: () => {
      const agent = tableAgent(table, {
        loading: false, error: false, canSelect: true, canSort: true,
        readCells: () => new Map(), readRowActions: () => new Map(),
      });
      return { ...agent, context: { ...agent.context, dataView: { id: `list-${i + 1}` }, detail: "x".repeat(1000) } };
    },
  }));
  const registration: PageAgentRegistration = {
    signal,
    read: () => {
      const agent = mergeComponentAgents(undefined, components, undefined, { confirmationPending })!;
      return { ...agent, context: { ...agent.context, activeModal, ...(confirmationPending ? { confirmationPending } : {}) } };
    },
    readAction: (_page, name) => {
      const [, id, action] = name.split(".");
      const component = components.find((item) => item.id === id);
      return component && action ? readComponentAgentAction(component, action, { confirmationPending }) : undefined;
    },
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, true);
  const read = await tool(event({ op: "read" }));
  assert.deepEqual(Object.keys(read.actions!), ["readActionCatalog", "readActions"]);
  assert.equal(read.actions!.readActionCatalog!.readOnly, true);
  assert.deepEqual(read.context, { activeModal });
  const execute = (action: string, args: AssistantJsonObject = {}) =>
    tool(event({ op: "execute", scope: read.scope!, action, args }));
  const target = "table.18.readRows";
  const firstTarget = "table.1.inspect";
  const readBoth = () => execute("readActions", { calls: [
    { action: firstTarget, args: {} }, { action: target, args: {} },
  ] });
  assert.equal((await execute(target)).status, "unavailable");
  const firstPage = await execute("readActionCatalog", { prefix: "table." });
  const nextCursor = (firstPage.output as { nextCursor?: string }).nextCursor;
  assert.ok(nextCursor);
  assert.equal((await execute("readActionCatalog", { cursor: nextCursor, prefix: "table.18." })).status, "invalid_args");
  const cursorPage = await execute("readActionCatalog", { cursor: nextCursor });
  assert.equal(cursorPage.status, "ok");
  assert.ok(Object.keys(cursorPage.actions ?? {}).every((name) => !Object.hasOwn(firstPage.actions!, name)));
  assert.deepEqual((await readBoth()).output, { reason: "batch_requires_listed_reads" });
  const names: string[] = [];
  let after: string | null = null;
  do {
    const batch = await execute("readActionCatalog", after ? { after, prefix: "table." } : { prefix: "table." });
    assert.equal(batch.status, "ok");
    names.push(...Object.keys(batch.actions ?? {}));
    after = (batch.output as { nextAfter: string | null }).nextAfter;
  } while (after);
  assert.deepEqual(names, Object.keys(registration.read(page)!.actions).sort());
  assert.deepEqual((await execute("readActionCatalog", { prefix: "table.18." })).context, {
    activeModal,
    components: [{ kind: "table", id: "18", dataView: { id: "list-18" } }],
  });
  assert.equal((await execute(target)).status, "ok");
  const mixed = await readBoth();
  assert.equal(mixed.status, "ok");
  assert.deepEqual((mixed.output as { results: { action: string; status: string }[] }).results.map(({ action, status }) => [action, status]), [
    [firstTarget, "ok"], [target, "ok"],
  ]);
  scopes[17]!.abort();
  assert.equal((await execute(target)).status, "unavailable");
  const stale = await execute("readActionCatalog", { cursor: nextCursor });
  assert.equal(stale.status, "invalid_args");
  assert.deepEqual(stale.output, { reason: "invalid_cursor" });
  const restarted = await execute("readActionCatalog", { prefix: "table." });
  assert.equal(restarted.status, "ok");
  assert.ok(restarted.actions?.[firstTarget]);
  confirmationPending = true;
  const confirming = await execute("readActionCatalog", { prefix: "table.1." });
  assert.equal(confirming.context?.confirmationPending, true);
  assert.deepEqual(Object.keys(confirming.actions!),
    ["table.1.inspect", "table.1.readRowActions", "table.1.readRows"]);
});

test("a catalog page leaves room for its scope, cursor, and page metadata", async () => {
  const signal = new AbortController().signal;
  const location = {
    key: "entries", signal,
    page: {
      pageId: "\\".repeat(128), feature: "\\".repeat(128), guideSlug: "\\".repeat(128), view: "\\".repeat(128),
      locale: "\\".repeat(64), siteId: "\\".repeat(256), moduleId: "\\".repeat(256),
    },
  };
  const largeSchema = definePageAction({
    description: "Read field definitions.", readOnly: true, input: z.strictObject({}),
    output: z.strictObject({ value: z.string().describe("x".repeat(10_550)) }),
    run: () => ({ status: "ok", output: { value: "field" } }),
  });
  const actions = { "form.1.inspect": largeSchema, "form.1.readFields": largeSchema, "form.1.readValues": largeSchema };
  const activeModal = { id: "x".repeat(900) };
  const registration: PageAgentRegistration = {
    signal,
    read: () => ({ context: {
      activeModal, components: [{ id: "1", kind: "form", label: "x".repeat(7_900) }],
    }, actions }),
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, true);
  const discovery = await tool(event({ op: "read" }));
  const execute = (action: string, args: AssistantJsonObject) =>
    tool(event({ op: "execute", scope: discovery.scope!, action, args }));
  const { callId, kind, ...first } = await execute("readActionCatalog", { prefix: "form." });
  assert.equal(first.status, "ok");
  assert.ok(JSON.stringify(first).length <= 32_768);
  assert.deepEqual(first.context, { activeModal });
  assert.deepEqual(Object.keys(first.actions!), ["form.1.inspect", "form.1.readFields"]);
  const cursor = (first.output as { nextCursor?: string }).nextCursor;
  assert.ok(cursor);
  const continuation = await execute("readActionCatalog", { cursor });
  assert.deepEqual(Object.keys(continuation.actions!), ["form.1.readValues"]);
  assert.equal((continuation.context?.components as unknown[])?.length, 1);
  assert.equal((await execute("form.1.inspect", {})).status, "ok");
});

test("oversized discovery and filtered catalog skip unrelated schemas and execute against live state", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  let unusedSchemaReads = 0;
  let selectedCount = 1;
  const unused = {
    readOnly: true as const,
    description: "Read unrelated data.",
    get inputSchema() { unusedSchemaReads++; return {}; },
    async execute() { return { status: "ok" as const }; },
  };
  const registration: PageAgentRegistration = {
    signal,
    read() {
      const count = selectedCount;
      return {
        context: { large: "x".repeat(33_000) },
        actions: {
          "unrelated.inspect": unused,
          "table.1.inspect": definePageAction({
            description: "Read current selection count.", readOnly: true, input: z.strictObject({}),
            run: () => ({ status: "ok", output: { selectedCount: count } }),
          }),
        },
      };
    },
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, true);
  const discovery = await tool(event({ op: "read" }));
  assert.deepEqual(discovery.output, { reason: "page_context_too_large", actionCount: 2 });
  assert.equal(unusedSchemaReads, 0);
  const catalog = await tool(event({ op: "execute", scope: discovery.scope!, action: "readActionCatalog", args: { prefix: "table." } }));
  assert.deepEqual(Object.keys(catalog.actions!), ["table.1.inspect"]);
  assert.equal(unusedSchemaReads, 0);
  selectedCount = 2;
  const result = await tool(event({ op: "execute", scope: discovery.scope!, action: "table.1.inspect", args: {} }));
  assert.deepEqual(result.output, { selectedCount: 2 });
  assert.equal(unusedSchemaReads, 0);
});

test("oversized output distinguishes an unavailable read from a completed mutation", async () => {
  const signal = new AbortController().signal;
  const location = { key: "entries", page, signal };
  const registration: PageAgentRegistration = {
    signal,
    read: () => ({ context: {}, actions: {
      inspect: definePageAction({
        readOnly: true,
        description: "Read current records.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", output: "x".repeat(40_000) }),
      }),
      open: definePageAction({
        description: "Open the editor.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", output: "x".repeat(40_000) }),
      }),
    } }),
  };
  const tool = createPageToolHandler(location, () => location, () => registration, signal, true);
  const read = await tool(event({ op: "read" }));
  const result = await tool(event({ op: "execute", scope: read.scope!, action: "open", args: {} }));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.output, { reason: "action_output_too_large" });
  const inspection = await tool(event({ op: "execute", scope: read.scope!, action: "inspect", args: {} }));
  assert.equal(inspection.status, "unavailable");
  assert.equal(inspection.page, undefined);
  assert.deepEqual(inspection.output, { reason: "action_output_too_large" });
});

test("route agent publishes the guide before loading actions and keeps it if the actions fail", async (testContext) => {
  const warn = testContext.mock.method(console, "warn", () => {});
  const actions = Promise.withResolvers<() => { context: {}; actions: {} }>();
  const published: unknown[] = [];
  const metadata = { guideSlug: "cms-entries", feature: "cms.entries", loadContext: () => actions.promise };
  const loader = loadPageAgent(async () => metadata, new AbortController().signal, (value) => published.push(value));
  await Promise.resolve();
  assert.deepEqual(published, [{ agent: metadata }]);
  actions.reject(new Error("Context chunk is unavailable"));
  await loader;
  assert.deepEqual(published, [{ agent: metadata }]);
  assert.equal(warn.mock.callCount(), 1);
});

test("a failed or abandoned route agent contributes no page context", async (testContext) => {
  const warn = testContext.mock.method(console, "warn", () => {});
  const publish = () => assert.fail("The route agent must not publish");
  await loadPageAgent(async () => { throw new Error("Agent chunk is unavailable"); }, new AbortController().signal, publish);
  assert.equal(warn.mock.callCount(), 1);
  const controller = new AbortController();
  const metadata = Promise.withResolvers<{ guideSlug: string; feature: string }>();
  const loader = loadPageAgent(() => metadata.promise, controller.signal, publish);
  controller.abort();
  metadata.resolve({ guideSlug: "cms-entries", feature: "cms.entries" });
  await loader;
  assert.equal(warn.mock.callCount(), 1);
});

test("a pending chat can read agent metadata once it loads on the same page", async () => {
  const controller = new AbortController();
  const initial = { key: "current-location", page: undefined, signal: controller.signal };
  const current = { ...initial, page };
  const tool = createPageToolHandler(initial, () => current, () => null, controller.signal, true);
  const read = event({ op: "read" });
  assert.deepEqual(await tool(read), { callId: read.callId, kind: "context", status: "ok", page, actions: {} });
});
