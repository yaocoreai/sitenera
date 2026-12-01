import assert from "node:assert/strict";
import test from "node:test";
import { validateCmsSettingValues } from "@admin/features/cms/form/validation.ts";
import { fromFormValues, toFormValues, type SettingField } from "@admin/features/cms/theme/data/settings.ts";
import {
  insertStoredSection,
  readStoredSection,
  readStoredSlotSections,
  removeStoredSection,
  reorderStoredSlot,
  pageSectionIdAllocator,
  replaceScopeSlots,
  replaceStoredSection,
  sectionKey,
  storedSlotFingerprint,
} from "@admin/features/cms/theme/data/slot-navigation.ts";
test("a copied component can be removed and reordered without changing the other slot", () => {
  const inserted = insertStoredSection(content, "page.main", {
    id: "home-hero-2",
    key: "home-hero",
    settings: { h1: "Copy" },
    settingBinds: {},
    messages: {},
  }, "home-hero-1");
  const ordered = JSON.parse(inserted.contentJson) as { slots: { header: Array<{ id: string }>; "page.main": Array<{ id: string; settings: { h1: string } }> } };
  assert.equal(inserted.id, "home-hero-2");
  assert.deepEqual(ordered.slots["page.main"].map((item) => item.id), ["home-hero-1", "home-hero-2"]);
  assert.equal(ordered.slots["page.main"][0]?.settings.h1, "");
  assert.equal(ordered.slots["page.main"][1]?.settings.h1, "Copy");
  assert.equal(ordered.slots.header[0]?.id, "header-1");

  const removed = removeStoredSection(inserted.contentJson, "page.main", "home-hero-1");
  assert.equal(readStoredSection(removed.contentJson, "page.main", "home-hero-1"), undefined);
  assert.equal((readStoredSection(removed.contentJson, "page.main", "home-hero-2")?.settings as { h1?: string } | undefined)?.h1, "Copy");
  assert.equal(readStoredSection(removed.contentJson, "header", "header-1")?.id, "header-1");

  const restored = insertStoredSection(removed.contentJson, "page.main", {
    id: "home-hero-1",
    key: "home-hero",
    settings: { h1: "" },
    settingBinds: {},
    messages: { title: "Old" },
  });
  const reordered = reorderStoredSlot(restored.contentJson, "page.main", ["home-hero-1", "home-hero-2"]);
  const slots = JSON.parse(reordered.contentJson) as { settings: { brandName: string }; slots: { header: Array<{ id: string }>; "page.main": Array<{ id: string; settings: { h1: string } }> } };
  assert.deepEqual(slots.slots["page.main"].map((item) => item.id), ["home-hero-1", "home-hero-2"]);
  assert.equal(slots.slots["page.main"][0]?.settings.h1, "");
  assert.equal(slots.slots["page.main"][1]?.settings.h1, "Copy");
  assert.equal(slots.slots.header[0]?.id, "header-1");
  assert.equal(slots.settings.brandName, "Studio");
});

test("draft slots stay in place when newer document settings arrive", () => {
  const draft = replaceStoredSection(content, "page.main", "home-hero-1", {
    id: "home-hero-1",
    key: "home-hero",
    settings: { h1: "Draft" },
    messages: {},
  });
  const base = JSON.stringify({
    settings: { brandName: "Updated" },
    slots: {
      header: [{ id: "header-1", key: "header", settings: { wordmark: "Server" }, settingBinds: {}, messages: {} }],
      "page.main": [{ id: "home-hero-1", key: "home-hero", settings: { h1: "" }, messages: {} }],
    },
  });
  const merged = replaceScopeSlots(base, draft, ["page.main"]);
  const saved = JSON.parse(merged) as {
    settings: { brandName: string };
    slots: { header: Array<{ settings: { wordmark: string } }>; "page.main": Array<{ settings: { h1: string } }> };
  };
  assert.equal(saved.settings.brandName, "Updated");
  assert.equal(saved.slots.header[0]?.settings.wordmark, "Server");
  assert.equal(saved.slots["page.main"][0]?.settings.h1, "Draft");
  assert.notEqual(storedSlotFingerprint(merged, ["page.main"]), storedSlotFingerprint(base, ["page.main"]));
  assert.equal(storedSlotFingerprint(merged, ["header"]), storedSlotFingerprint(base, ["header"]));
});

const content = JSON.stringify({
  settings: { brandName: "Studio" },
  slots: {
    header: [{
      id: "header-1",
      key: "header",
      settings: { wordmark: "" },
      settingBinds: { wordmark: "{{ site.name }}" },
      messages: {},
    }],
    "page.main": [{
      id: "home-hero-1",
      key: "home-hero",
      settings: { h1: "", blockId: "old-hero" },
      messages: { title: "Old" },
    }],
  },
});

test("saving a component replaces only that component's settings", () => {
  const next = replaceStoredSection(content, "page.main", "home-hero-1", {
    id: "home-hero-1",
    key: "home-hero",
    settings: { h1: "Added" },
    messages: {},
  });
  const saved = JSON.parse(next) as {
    settings: { brandName: string };
    slots: {
      header: Array<{ settings: { wordmark: string }; settingBinds: { wordmark: string } }>;
      "page.main": Array<{ settings: { h1: string }; messages: Record<string, string> }>;
    };
  };
  assert.equal(saved.slots["page.main"][0]?.settings.h1, "Added");
  assert.deepEqual(saved.slots["page.main"][0]?.messages, {});
  assert.equal(saved.slots.header[0]?.settings.wordmark, "");
  assert.equal(saved.slots.header[0]?.settingBinds.wordmark, "{{ site.name }}");
  assert.equal(saved.settings.brandName, "Studio");
  const stored = readStoredSection(next, "page.main", "home-hero-1");
  assert.equal(stored?.id, "home-hero-1");
  assert.equal((stored?.settings as { blockId?: string } | undefined)?.blockId, "old-hero");
  assert.equal((stored?.settings as { h1?: string } | undefined)?.h1, "Added");
});

test("a missing component cannot be saved", () => {
  assert.equal(readStoredSection(content, "page.main", "missing"), undefined);
  assert.throws(() => replaceStoredSection(content, "page.main", "missing", { id: "missing" }), /Component is missing/);
});

test("stored sections use the saved IDs and reject a missing ID", () => {
  const input = {
    labels: new Map([["header", "Header"]]),
    slots: [{ key: "header", label: "Header", scope: "layout" as const, groups: ["site-header"] }],
    templateContentJson: JSON.stringify({ slots: {} }),
  };
  const read = (items: unknown[]) => readStoredSlotSections({
    ...input, themeContentJson: JSON.stringify({ slots: { header: items } }),
  });
  const [section] = read([{ id: "17", key: "header", settings: { wordmark: "Studio" } }]);
  assert.equal(section?.id, "17");
  assert.equal(section?.values.wordmark, "Studio");
  assert.throws(() => read([{ key: "header", setting: { wordmark: "Old" } }]), /Invalid section/);
});

test("section IDs avoid all component IDs and manual anchors on the page", (t) => {
  t.mock.method(Math, "random", () => 0);
  const layout = JSON.stringify({ slots: { header: [{ id: "1", key: "header", settings: { blockId: "raa" } }] } });
  const template = JSON.stringify({ slots: { top: [{ id: "rab", key: "hero" }] } });
  const page = JSON.stringify({ slots: { main: [{ id: "rac", key: "note" }] } });
  const allocatePage = pageSectionIdAllocator("page", { layoutJson: layout, templateJson: template, pageJson: page }, ["rad"]);
  const id = allocatePage();
  assert.equal(id, "rae");
  assert.equal(allocatePage(), "raf");
  assert.equal(sectionKey("page", "main", id), "page:main:rae");
  assert.equal(pageSectionIdAllocator("layout", { layoutJson: "", templateJson: "" })(), "aaa");
  assert.equal(pageSectionIdAllocator("template", { layoutJson: "", templateJson: "" })(), "iaa");
});
