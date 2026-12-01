import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAgentPages } from "../src/common/agent/pages.ts";
import { adminAgentRoutes } from "../src/config/routes.ts";
import { agent, type ThemeEditorAgentState } from "../src/features/cms/theme/agent/context.ts";

test("theme editor is a workspace route linked to the existing theme guide", async () => {
  const route = adminAgentRoutes.find((item) => item.path === "/cms/themes/:themeId/edit")!;
  assert.equal(route.layout, "workspace");
  const [editor] = await loadAgentPages([route]);
  assert.equal(editor?.id, "cms-themes-edit");
  assert.equal(editor?.guideSlug, "cms-themes");
  assert.deepEqual(editor?.params, ["themeId"]);
});

test("theme editor tools use current catalog IDs and revision-scoped draft changes", async () => {
  const selected: string[] = [];
  const added: string[] = [];
  const hero = { id: "hero", label: "Hero", agentDescription: "Full-width carousel with overlay text." };
  const state: ThemeEditorAgentState = {
    context: {},
    catalog: { pages: [{ id: "one", label: "Page One" }, { id: "two", label: "Page Two" }], slots: [{ id: "page:main", label: "Main" }],
      layout: [{ id: "layout", label: "Site", agentDescription: "Shared site shell." }],
      templates: [{ id: "ad", label: "Advertisement", detail: "plan-a.advertisement", agentDescription: "Single-column page.", rendersLayoutSlots: false }],
      sectionTypes: [hero], surfaces: [{ id: "canvas", label: "Canvas" }] },
    sectionTypesForSlot: (id) => id === "page:main" ? [hero] : id === "layout:header" ? [] : undefined,
    selectableKinds: ["pages", "surfaces"],
    select: (kind, id) => { selected.push(kind, id); return true; },
    panels: ["page"],
    openPanel: (panel) => { selected.push(panel); return true; },
    draftRevision: "current",
    addSection: (slot, key) => {
      added.push(slot, key);
      return { status: "ok", output: { saved: false } };
    },
  };
  const { actions } = agent(state);
  assert.ok(actions.listItems!.description.length <= 400);
  const signal = new AbortController().signal;
  const execute = (name: string, args: Parameters<(typeof actions)[string]["execute"]>[0]) => actions[name]!.execute(args, signal);
  assert.deepEqual(await execute("listItems", { kind: "pages", query: "PAGE", limit: 1, offset: 1 }), {
    status: "ok", output: { kind: "pages", total: 2, nextOffset: null, items: [{ id: "two", label: "Page Two", detail: null, scope: null }] },
  });
  assert.deepEqual(await execute("listItems", { kind: "layout" }), {
    status: "ok", output: { kind: "layout", total: 1, nextOffset: null, items: [{ id: "layout", label: "Site", detail: null, scope: null, agentDescription: "Shared site shell." }] },
  });
  assert.deepEqual(await execute("listItems", { kind: "templates", query: "advertisement single-column" }), {
    status: "ok", output: { kind: "templates", total: 1, nextOffset: null, items: [
      { id: "ad", label: "Advertisement", detail: "plan-a.advertisement", scope: null, agentDescription: "Single-column page.", rendersLayoutSlots: false },
    ] },
  });
  assert.deepEqual(await execute("listItems", { kind: "sectionTypes", slotId: "page:main", query: "CAROUSEL" }), {
    status: "ok", output: { kind: "sectionTypes", total: 1, nextOffset: null, items: [{ ...hero, detail: null, scope: null }] },
  });
  assert.deepEqual(await execute("listItems", { kind: "sectionTypes", slotId: "page:main", query: "HERO, overlay CAROUSEL" }), {
    status: "ok", output: { kind: "sectionTypes", total: 1, nextOffset: null, items: [{ ...hero, detail: null, scope: null }] },
  });
  assert.deepEqual(await execute("listItems", { kind: "sectionTypes", slotId: "page:main", query: "carousel poster" }), {
    status: "ok", output: { kind: "sectionTypes", total: 0, nextOffset: null, items: [] },
  });
  assert.deepEqual(await execute("listItems", { kind: "sectionTypes", slotId: "layout:header" }), {
    status: "ok", output: { kind: "sectionTypes", total: 0, nextOffset: null, items: [] },
  });
  assert.equal((await execute("listItems", { kind: "sectionTypes", slotId: "unknown" })).status, "unavailable");
  assert.equal((await execute("listItems", { kind: "pages", slotId: "page:main" })).status, "invalid_args");
  assert.equal((await execute("selectItem", { kind: "pages", id: "missing" })).status, "unavailable");
  assert.equal((await execute("selectItem", { kind: "pages", id: "two" })).status, "ok");
  assert.equal((await execute("openPanel", { panel: "layout" })).status, "unavailable");
  assert.equal((await execute("openPanel", { panel: "page" })).status, "ok");
  assert.equal((await execute("selectItem", { kind: "surfaces", id: "canvas" })).status, "ok");
  assert.deepEqual(selected, ["pages", "two", "page", "surfaces", "canvas"]);
  assert.equal((await execute("addSection", { slotId: "page:main", sectionKey: "hero", draftRevision: "old" })).status, "unavailable");
  assert.deepEqual(await execute("addSection", { slotId: "page:main", sectionKey: "hero", draftRevision: "current" }),
    { status: "ok", output: { saved: false } });
  assert.deepEqual(added, ["page:main", "hero"]);
  assert.equal(Object.hasOwn(actions, "publish"), false);

  const guarded = agent({ ...state, formDraftUnsaved: true }).actions;
  const blocked = { status: "unavailable", output: { reason: "unsaved_form_draft" } };
  assert.deepEqual(await guarded.openPanel!.execute({ panel: "page" }, signal), blocked);
  assert.deepEqual(await guarded.selectItem!.execute({ kind: "pages", id: "two" }, signal), blocked);
  assert.deepEqual(await guarded.addSection!.execute({ slotId: "page:main", sectionKey: "hero", draftRevision: "current" }, signal), blocked);
  assert.deepEqual(await guarded.selectItem!.execute({ kind: "surfaces", id: "canvas" }, signal), blocked);
  assert.deepEqual(selected, ["pages", "two", "page", "surfaces", "canvas"]);
  assert.deepEqual(added, ["page:main", "hero"]);

  const planning = agent({
    ...state, catalog: { sectionTypes: [hero] }, draftRevision: undefined, sectionTypesForSlot: undefined,
  }).actions;
  assert.deepEqual(await planning.listItems!.execute({ kind: "sectionTypes", query: "carousel overlay" }, signal), {
    status: "ok", output: { kind: "sectionTypes", total: 1, nextOffset: null, items: [{ ...hero, detail: null, scope: null }] },
  });
  assert.equal((await planning.listItems!.execute({ kind: "sectionTypes", slotId: "page:main" }, signal)).status, "unavailable");
  assert.equal(Object.hasOwn(planning, "addSection"), false);
});
