import assert from "node:assert/strict";
import test from "node:test";
import {
  layoutDetailBase as adminLayoutBase,
  pageDetailBase as adminPageBase,
  templateDetailBase as adminTemplateBase,
} from "@admin/features/cms/theme/data/detail-translation.ts";
import { themeDocument } from "@platform/theme/adapt.ts";
import { mergeThemeTranslation, pickThemeTranslation, themeTranslationCatalog } from "@service/features/cms/theme/content-translation.ts";
import {
  layoutDetailBase,
  pageDetailBase,
  templateDetailBase,
  templateTranslationPrefix,
  themeContentTranslation,
} from "@service/features/cms/theme/details.ts";
import { messageDefaults } from "@platform/theme/define.ts";
import layoutSetting from "@theme/layout/setting.ts";
import errorSetting from "@theme/templates/error/setting.ts";

const layoutMessages = messageDefaults(layoutSetting.messages);

const catalog = themeTranslationCatalog({
  layout: {
    settings: [
      { type: "text", id: "brandName", locale: true },
      { type: "color", id: "colors.background" },
    ],
  },
  templates: [{
    key: "page",
    settings: [
      { type: "text", id: "title", locale: true },
    ],
  }],
  sections: [{
    key: "header",
    settings: [
      { type: "text", id: "wordmark", locale: true },
      { type: "code", id: "snippet", locale: true },
      { type: "html", id: "note", locale: true },
      {
        type: "array",
        id: "nav",
        items: {
          type: "object",
          fields: [
            { type: "text", id: "href" },
            { type: "text", id: "label", locale: true },
          ],
        },
      },
    ],
  }],
});

test("theme, template, and page translations keep messages and locale settings", () => {
  const content = JSON.stringify({
    settings: {
      brandName: "Studio",
      "colors.background": "#fff",
      title: "Page",
    },
    settingBinds: { brandName: "{{ entry.id }}" },
    messages: { title: "Hello", skip: 1 },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: {
          wordmark: "Mark",
          snippet: { language: "html", content: "<p>Hi</p>" },
          note: { content: "<p>Note</p>", references: [{ reference: "asset.link", id: "link-1" }] },
          nav: [{ href: "/", label: "Home" }, { href: "/news", label: "News" }],
        },
        settingBinds: {},
        messages: { open: "Open" },
      }],
    },
  });
  assert.equal(layoutDetailBase("site", "theme"), adminLayoutBase("site", "theme"));
  assert.equal(layoutDetailBase("site", "theme"), "cms.layout.site.theme");
  assert.equal(templateDetailBase("site", "theme", "template"), adminTemplateBase("site", "theme", "template"));
  assert.equal(pageDetailBase("site", "module", "entry"), adminPageBase("site", "module", "entry"));
  assert.equal(pageDetailBase("site", "module", "entry"), "cms.module.site.module.page.entry");
  assert.deepEqual(themeContentTranslation(content, catalog, { kind: "layout" }), {
    settings: { brandName: "Studio" },
    messages: { title: "Hello" },
    slots: {
      header: {
        "header-1": {
          settings: {
            wordmark: "Mark",
            snippet: { content: "<p>Hi</p>" },
            note: { content: "<p>Note</p>" },
            nav: [{ label: "Home" }, { label: "News" }],
          },
          messages: { open: "Open" },
        },
      },
    },
  });
  assert.deepEqual(themeContentTranslation(content, catalog, { kind: "template", templateKey: "page.default" }), {
    settings: { title: "Page" },
    messages: { title: "Hello" },
    slots: {
      header: {
        "header-1": {
          settings: {
            wordmark: "Mark",
            snippet: { content: "<p>Hi</p>" },
            note: { content: "<p>Note</p>" },
            nav: [{ label: "Home" }, { label: "News" }],
          },
          messages: { open: "Open" },
        },
      },
    },
  });
  assert.deepEqual(themeContentTranslation(content, catalog, { kind: "page" }), {
    messages: { title: "Hello" },
    slots: {
      header: {
        "header-1": {
          settings: {
            wordmark: "Mark",
            snippet: { content: "<p>Hi</p>" },
            note: { content: "<p>Note</p>" },
            nav: [{ label: "Home" }, { label: "News" }],
          },
          messages: { open: "Open" },
        },
      },
    },
  });
  assert.deepEqual(mergeThemeTranslation(JSON.parse(content), {
    settings: { brandName: "Atelier" },
    messages: { title: "Bonjour" },
    slots: {
      header: {
        "header-1": {
          settings: {
            wordmark: "Marque",
            nav: [{ label: "Accueil" }, { label: "Actu" }],
          },
          messages: { open: "Ouvrir" },
        },
      },
    },
  }), {
    settings: {
      brandName: "Atelier",
      "colors.background": "#fff",
      title: "Page",
    },
    settingBinds: { brandName: "{{ entry.id }}" },
    messages: { title: "Bonjour", skip: 1 },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: {
          wordmark: "Marque",
          snippet: { language: "html", content: "<p>Hi</p>" },
          note: { content: "<p>Note</p>", references: [{ reference: "asset.link", id: "link-1" }] },
          nav: [{ href: "/", label: "Accueil" }, { href: "/news", label: "Actu" }],
        },
        settingBinds: {},
        messages: { open: "Ouvrir" },
      }],
    },
  });
});

test("theme translation reads only stored settings from the document and its sections", () => {
  const source = {
    settings: { brandName: "Studio" },
    setting: { brandName: "Obsolete" },
    slots: { header: [{ id: "hero", key: "header", settings: { wordmark: "Mark" }, setting: { wordmark: "Obsolete" } }] },
  };
  assert.deepEqual(themeContentTranslation(JSON.stringify(source), catalog, { kind: "layout" }), {
    settings: { brandName: "Studio" },
    slots: { header: { hero: { settings: { wordmark: "Mark" } } } },
  });
});

test("identified sections and array items keep their translation after reordering", () => {
  const source = {
    slots: {
      main: [
        { id: "body", key: "header", settings: { wordmark: "Body", nav: [{ id: "news", href: "/news", label: "News" }, { id: "home", href: "/", label: "Home" }] }, messages: { open: "Body" } },
        { id: "hero", key: "header", settings: { wordmark: "Hero" }, messages: {} },
      ],
    },
  };
  assert.deepEqual(themeContentTranslation(JSON.stringify(source), catalog, { kind: "page" }), {
    slots: {
      main: {
        body: {
          settings: { wordmark: "Body", nav: { news: { label: "News" }, home: { label: "Home" } } },
          messages: { open: "Body" },
        },
        hero: { settings: { wordmark: "Hero" } },
      },
    },
  });
  assert.deepEqual(mergeThemeTranslation(source, {
    slots: {
      main: {
        hero: { settings: { wordmark: "\u9996\u5c4f" } },
        body: { settings: { wordmark: "\u6b63\u6587", nav: { home: { label: "\u9996\u9875" }, news: { label: "\u8bb0\u5f55" } } }, messages: { open: "\u6253\u5f00" } },
      },
    },
  }), {
    slots: {
      main: [
        { id: "body", key: "header", settings: { wordmark: "\u6b63\u6587", nav: [{ id: "news", href: "/news", label: "\u8bb0\u5f55" }, { id: "home", href: "/", label: "\u9996\u9875" }] }, messages: { open: "\u6253\u5f00" } },
        { id: "hero", key: "header", settings: { wordmark: "\u9996\u5c4f" }, messages: {} },
      ],
    },
  });
  assert.deepEqual(mergeThemeTranslation(source, {
    slots: {
      main: [
        { settings: { wordmark: "\u65e7\u6b63\u6587" } },
        { settings: { wordmark: "\u65e7\u9996\u5c4f" } },
      ],
    },
  }).slots, {
    main: [
      { id: "body", key: "header", settings: { wordmark: "\u65e7\u6b63\u6587", nav: [{ id: "news", href: "/news", label: "News" }, { id: "home", href: "/", label: "Home" }] }, messages: { open: "Body" } },
      { id: "hero", key: "header", settings: { wordmark: "\u65e7\u9996\u5c4f" }, messages: {} },
    ],
  });
});

test("layout message defaults enter the translation source until content stores a string", () => {
  const withDefaults = themeTranslationCatalog({
    layout: {
      settings: [],
      messages: [
        { type: "paragraph", content: "Editor note. Not stored." },
        { type: "message", id: "consent.title", default: "Your consent choices" },
        { type: "message", id: "consent.acceptAll", default: "Accept all" },
      ],
    },
    templates: [],
    sections: [{
      key: "header",
      settings: [],
      messages: [
        { type: "paragraph", content: "Section note." },
        { type: "message", id: "open", default: "Open" },
      ],
    }],
  });
  const content = {
    slots: {
      header: [{ id: "header-1", key: "header", settings: {}, messages: { open: "" } }],
    },
  };
  assert.deepEqual(themeContentTranslation(JSON.stringify(content), withDefaults, { kind: "layout" }), {
    messages: { "consent.title": "Your consent choices", "consent.acceptAll": "Accept all" },
    slots: {
      header: { "header-1": { messages: { open: "" } } },
    },
  });
  const storedTitle = themeContentTranslation(JSON.stringify({
    messages: { "consent.title": "\u9009\u62e9" },
    slots: {},
  }), withDefaults, { kind: "layout" });
  assert.deepEqual(storedTitle, {
    messages: { "consent.title": "\u9009\u62e9", "consent.acceptAll": "Accept all" },
  });
  assert.deepEqual(mergeThemeTranslation(content, {
    messages: { "consent.title": "\u4f60\u7684\u540c\u610f\u9009\u62e9", "consent.acceptAll": "\u5168\u90e8\u63a5\u53d7" },
  }), {
    messages: { "consent.title": "\u4f60\u7684\u540c\u610f\u9009\u62e9", "consent.acceptAll": "\u5168\u90e8\u63a5\u53d7" },
    slots: content.slots,
  });
});

test("tree nodes with ids keep translations after reordering", () => {
  const tree = themeTranslationCatalog({
    layout: {
      settings: [{
        id: "menu",
        type: "tree",
        locale: true,
        fields: [{ id: "label", type: "text", locale: true }, { id: "href", type: "text" }],
      }],
    },
    templates: [],
    sections: [],
  });
  const content = {
    settings: {
      menu: [
        { id: "news", label: "News", href: "/news", children: [{ id: "post", label: "Post", href: "/news/post" }] },
        { id: "home", label: "Home", href: "/" },
      ],
    },
    slots: {},
  };
  assert.deepEqual(themeContentTranslation(JSON.stringify(content), tree, { kind: "layout" }), {
    settings: {
      menu: {
        news: { label: "News", children: { post: { label: "Post" } } },
        home: { label: "Home" },
      },
    },
  });
  assert.deepEqual(mergeThemeTranslation(content, {
    settings: {
      menu: {
        home: { label: "\u9996\u9875" },
        news: { label: "\u8bb0\u5f55", children: { post: { label: "\u6587\u7ae0" } } },
      },
    },
  }), {
    settings: {
      menu: [
        { id: "news", label: "\u8bb0\u5f55", href: "/news", children: [{ id: "post", label: "\u6587\u7ae0", href: "/news/post" }] },
        { id: "home", label: "\u9996\u9875", href: "/" },
      ],
    },
    slots: {},
  });
});

test("a stored full document only overlays locale paths", () => {
  const catalog = themeTranslationCatalog({
    layout: { settings: [{ id: "brandName", type: "text", locale: true }, { id: "colors.background", type: "color" }] },
    templates: [],
    sections: [{
      key: "header",
      settings: [
        { id: "wordmark", type: "text", locale: true },
        { id: "href", type: "text" },
        { id: "nav", type: "array", items: { type: "object", fields: [{ id: "label", type: "text", locale: true }, { id: "href", type: "text" }] } },
      ],
    }],
  });
  const source = {
    settings: { brandName: "Studio", "colors.background": "#fff" },
    messages: { "site.skipToContent": "Skip" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: { wordmark: "Studio", href: "/", nav: [{ href: "/", label: "Home" }, { href: "/news", label: "News" }] },
        messages: {},
      }],
    },
  };
  const mask = themeContentTranslation(JSON.stringify(source), catalog, { kind: "layout" });
  const stored = {
    settings: { brandName: "\u5de5\u4f5c\u5ba4", "colors.background": "#000" },
    settingBinds: { brandName: "\u7ed1\u5b9a" },
    messages: { "site.skipToContent": "\u8df3\u5230\u5185\u5bb9" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: {
          wordmark: "\u5de5\u4f5c\u5ba4",
          href: "/zh",
          nav: [{ href: "/zh", label: "\u9996\u9875" }, { href: "/zh/news", label: "\u8bb0\u5f55" }],
        },
        messages: {},
      }],
    },
  };
  assert.deepEqual(mergeThemeTranslation(source, pickThemeTranslation(mask, stored)), {
    settings: { brandName: "\u5de5\u4f5c\u5ba4", "colors.background": "#fff" },
    messages: { "site.skipToContent": "\u8df3\u5230\u5185\u5bb9" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: { wordmark: "\u5de5\u4f5c\u5ba4", href: "/", nav: [{ href: "/", label: "\u9996\u9875" }, { href: "/news", label: "\u8bb0\u5f55" }] },
        messages: {},
      }],
    },
  });
  assert.deepEqual(mergeThemeTranslation(source, pickThemeTranslation(mask, {
    settings: { brandName: "\u5de5\u4f5c\u5ba4" },
    messages: { "site.skipToContent": "\u8df3\u5230\u5185\u5bb9" },
    slots: { header: { "header-1": { settings: { wordmark: "\u5de5\u4f5c\u5ba4" } } } },
  })), {
    settings: { brandName: "\u5de5\u4f5c\u5ba4", "colors.background": "#fff" },
    messages: { "site.skipToContent": "\u8df3\u5230\u5185\u5bb9" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: { wordmark: "\u5de5\u4f5c\u5ba4", href: "/", nav: [{ href: "/", label: "Home" }, { href: "/news", label: "News" }] },
        messages: {},
      }],
    },
  });
});

test("returned theme document keeps colors, binds, and references", () => {
  const catalog = themeTranslationCatalog({
    layout: { settings: [{ id: "brandName", type: "text", locale: true }, { id: "colors.background", type: "color" }] },
    templates: [],
    sections: [{
      key: "header",
      settings: [
        { id: "wordmark", type: "text", locale: true },
        { id: "nav", type: "array", items: { type: "object", fields: [{ id: "label", type: "text", locale: true }, { id: "href", type: "text" }] } },
      ],
    }],
  });
  const source = {
    settings: { brandName: "Studio", "colors.background": "#ffffff" },
    settingBinds: { brandName: "{{ site.fields.title | default: setting.value }}" },
    messages: { "site.skipToContent": "Skip" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        settings: {
          wordmark: "Studio",
          nav: [{ href: "/", label: "Home" }],
          entry: { reference: "module.article", id: "menu-1" },
        },
        settingBinds: {},
        messages: {},
      }],
    },
  };
  const mask = themeContentTranslation(JSON.stringify(source), catalog, { kind: "layout" });
  const merged = mergeThemeTranslation(source, pickThemeTranslation(mask, {
    settings: { brandName: "\u9648\u5de5\u4e0d\u6478\u9c7c", "colors.background": "#000000" },
    settingBinds: { brandName: "\u574f\u7ed1\u5b9a" },
    messages: { "site.skipToContent": "\u8df3\u5230\u6b63\u6587" },
    slots: {
      header: [{
        id: "header-1",
        key: "translated-header",
        settings: {
          wordmark: "\u9648\u5de5\u4e0d\u6478\u9c7c",
          nav: [{ href: "/zh", label: "\u9996\u9875" }],
          entry: { reference: "module.article", id: "translated-menu" },
        },
      }],
    },
  }));
  assert.deepEqual(themeDocument(merged, "theme-1"), {
    id: "theme-1",
    setting: { brandName: "\u9648\u5de5\u4e0d\u6478\u9c7c", "colors.background": "#ffffff" },
    settingBinds: { brandName: "{{ site.fields.title | default: setting.value }}" },
    messages: { "site.skipToContent": "\u8df3\u5230\u6b63\u6587" },
    slots: {
      header: [{
        id: "header-1",
        key: "header",
        setting: {
          wordmark: "\u9648\u5de5\u4e0d\u6478\u9c7c",
          nav: [{ href: "/", label: "\u9996\u9875" }],
          entry: { reference: "module.article", id: "menu-1" },
        },
        settingBinds: {},
        messages: {},
      }],
    },
  });
});
