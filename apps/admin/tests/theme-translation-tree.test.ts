import assert from "node:assert/strict";
import test from "node:test";
import type { LayoutDefinition, SectionDefinition, SettingField, TemplateDefinition } from "../src/features/cms/theme/data/settings.ts";
import { themeTranslationTree } from "../src/features/cms/theme/data/theme-translation-tree.ts";
import { mergeThemeTranslation, projectThemeScope, themeTranslationCatalog } from "@service/features/cms/theme/content-translation.ts";

test("editor translation tree matches the stored projection", () => {
  const layout = {
    type: "layout",
    key: "layout",
    label: "Layout",
    settings: [textField("brandName", true), textField("width")],
    messages: [messageField("notice.preview", "Preview")],
    slots: [{ key: "header", label: "Header", scope: "layout", groups: ["header"] }],
  } satisfies LayoutDefinition;
  const templates = [{
    type: "template",
    key: "page",
    label: "Page",
    layout: true,
    settings: [],
    messages: [],
    slots: [{ key: "main", label: "Main", scope: "page", groups: ["content"] }],
  } satisfies TemplateDefinition];
  const sections = [{
    type: "section",
    key: "search",
    label: "Search",
    groups: ["header"],
    settings: [textField("searchPlaceholder", true), switchField("enabled")],
    messages: [messageField("look", "Look")],
  } satisfies SectionDefinition];
  const content = {
    settings: { brandName: "Example Company", width: "1200" },
    messages: { "notice.preview": "\u4f60\u6b63\u5728\u9884\u89c8\u672a\u53d1\u5e03\u7684\u4e3b\u9898" },
    slots: {
      header: [{
        id: "block-1",
        key: "search",
        settings: { searchPlaceholder: "\u641c\u7d22", enabled: true },
        messages: { look: "\u770b\u770b" },
      }],
      main: [{
        id: "page-1",
        key: "search",
        settings: { searchPlaceholder: "\u9875\u9762" },
        messages: { look: "\u9875" },
      }],
    },
  };
  const catalog = {
    layout: {
      settings: [{ type: "text", id: "brandName", locale: true }, { type: "text", id: "width" }],
      messages: { "notice.preview": "Preview" },
      slots: [{ key: "header", scope: "layout" as const }],
    },
    templates: [{
      key: "page",
      settings: [],
      messages: {},
      slots: [{ key: "main", scope: "page" as const }],
    }],
    sections: [{
      key: "search",
      settings: [{ type: "text", id: "searchPlaceholder", locale: true }, { type: "switch", id: "enabled" }],
      messages: { look: "Look" },
    }],
  };
  const contentJson = JSON.stringify(content);
  const layoutTree = themeTranslationTree({
    contentJson,
    scope: "layout",
    layout,
    templates,
    sections,
  });
  assert.deepEqual(layoutTree, projectThemeScope(content, catalog, { kind: "layout" }));
  assert.deepEqual(layoutTree, {
    settings: { brandName: "Example Company" },
    messages: { "notice.preview": "\u4f60\u6b63\u5728\u9884\u89c8\u672a\u53d1\u5e03\u7684\u4e3b\u9898" },
    slots: {
      header: {
        "block-1": {
          settings: { searchPlaceholder: "\u641c\u7d22" },
          messages: { look: "\u770b\u770b" },
        },
      },
    },
  });
  const pageTree = themeTranslationTree({
    contentJson,
    scope: "page",
    layout,
    templates,
    templateKey: "page.home",
    sections,
  });
  assert.deepEqual(pageTree, projectThemeScope(content, catalog, { kind: "page" }));
  assert.deepEqual(pageTree.slots, {
    main: {
      "page-1": {
        settings: { searchPlaceholder: "\u9875\u9762" },
        messages: { look: "\u9875" },
      },
    },
  });
});

function textField(id: string, locale = false): SettingField {
  return { type: "text", id, label: id, default: "", ...(locale ? { locale: true } : {}) };
}

function switchField(id: string): SettingField {
  return { type: "switch", id, label: id, default: false };
}

function messageField(id: string, value: string): SettingField {
  return { type: "textarea", id, label: id, default: value };
}
