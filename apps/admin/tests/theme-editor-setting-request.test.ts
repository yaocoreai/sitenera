import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import test from "node:test";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

const origin = "http://theme.test";

test("theme editor requests /_setting_ once per initialization", async () => {
  const settingUrls: string[] = [];
  const issuedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const themeSettings = {
    data: {
      layout: { label: "Layout", slots: [{ key: "main", label: "Main" }] },
      templates: [{ key: "page", label: "Page", slots: [] }],
      sections: [{
        key: "hero", label: "Hero", groups: ["content"],
        settings: [
          { type: "field", id: "product", label: "Product", module: "product", default: "{{ entry.fields.title }}" },
          { type: "fields", id: "headline", label: "Headline", module: ["article", "product"], default: "{{ article.entry.fields.title }}" },
        ],
      }],
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.toString() : String(input);
    const parsed = new URL(url);
    if (parsed.pathname === "/_setting_") {
      settingUrls.push(parsed.pathname);
      return Response.json(themeSettings);
    }
    if (parsed.pathname === "/_/admin/cms-theme/editor-ticket-issue") {
      return Response.json({
        data: {
          webOrigin: origin,
          ticket: "editor-ticket",
          permissions: ["setting", "preview"],
          issuedAt,
          expiresAt,
        },
      });
    }
    return new Response("unexpected", { status: 500 });
  };

  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: {
      alias: { "@admin": adminRoot },
    },
    define: {
      "import.meta.env.SERVICE_ORIGINS": JSON.stringify(origin),
    },
  });

  try {
    const settings = await server.ssrLoadModule("/features/cms/theme/data/settings.ts") as {
      beginThemeManifest: () => Promise<unknown>;
      loadLayoutDefinition: () => Promise<unknown>;
      loadTemplateNavigation: (key: string) => Promise<{ sections: { settings: unknown[] }[] }>;
      loadPageEditorDefinitions: () => Promise<unknown>;
      subscribeThemeManifest: (listener: () => void) => () => void;
      themeManifestTexts: () => readonly string[];
    };

    assert.deepEqual(settings.themeManifestTexts(), []);
    assert.equal(settingUrls.length, 0);
    let manifestUpdates = 0;
    const unsubscribe = settings.subscribeThemeManifest(() => {
      manifestUpdates += 1;
    });

    const first = settings.beginThemeManifest();
    const overlapped = settings.beginThemeManifest();
    await Promise.all([
      first,
      overlapped,
      settings.loadLayoutDefinition(),
      settings.loadTemplateNavigation("page"),
      settings.loadPageEditorDefinitions(),
    ]);
    assert.equal(settingUrls.length, 1);
    assert.equal(manifestUpdates, 1);
    const navigation = await settings.loadTemplateNavigation("page");
    assert.deepEqual(navigation.sections[0]?.settings, [
      { type: "text", id: "product", label: "Product", fieldModules: ["product"], locale: false, default: "{{ entry.fields.title }}" },
      { type: "text", id: "headline", label: "Headline", fieldModules: ["article", "product"], locale: false, default: "{{ article.entry.fields.title }}" },
    ]);

    await Promise.all([
      settings.loadLayoutDefinition(),
      settings.loadTemplateNavigation("page"),
      settings.loadPageEditorDefinitions(),
    ]);
    assert.equal(settingUrls.length, 1);

    await settings.beginThemeManifest();
    assert.equal(settingUrls.length, 2);
    assert.equal(manifestUpdates, 2);
    await settings.loadLayoutDefinition();
    assert.equal(settingUrls.length, 2);

    settingUrls.length = 0;
    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : input instanceof URL ? input.toString() : String(input);
      const parsed = new URL(url);
      if (parsed.pathname === "/_setting_") {
        settingUrls.push(parsed.pathname);
        return new Response("no", { status: 500 });
      }
      return new Response("unexpected", { status: 500 });
    };
    await assert.rejects(settings.beginThemeManifest());
    assert.equal(settingUrls.length, 1);
    assert.equal(manifestUpdates, 2);

    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : input instanceof URL ? input.toString() : String(input);
      const parsed = new URL(url);
      if (parsed.pathname === "/_setting_") {
        settingUrls.push(parsed.pathname);
        return Response.json(themeSettings);
      }
      return new Response("unexpected", { status: 500 });
    };
    await settings.beginThemeManifest();
    await Promise.all([
      settings.loadLayoutDefinition(),
      settings.loadTemplateNavigation("page"),
    ]);
    assert.equal(settingUrls.length, 2);
    assert.equal(manifestUpdates, 3);
    unsubscribe();
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
  }
});

test("the same theme content is converted once", async () => {
  const posts: string[] = [];
  const issuedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.toString() : String(input);
    const parsed = new URL(url);
    if (parsed.pathname === "/_/admin/cms-theme/editor-ticket-issue") {
      return Response.json({
        data: {
          webOrigin: origin,
          ticket: "editor-ticket",
          permissions: ["setting", "preview"],
          issuedAt,
          expiresAt,
        },
      });
    }
    if (parsed.pathname === "/_setting_" && init?.method === "POST") {
      posts.push(String(init.body));
      const sent = JSON.parse(String(init.body)) as { content?: { settings?: { title?: string } } };
      return Response.json({ data: { settings: { title: sent.content?.settings?.title, ok: true } } });
    }
    return new Response("unexpected", { status: 500 });
  };
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify(origin) },
  });
  try {
    const settings = await server.ssrLoadModule("/features/cms/theme/data/theme-settings.ts") as {
      compatibleThemeContent: (type: "layout", key: string, content: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    const content = { settings: { title: "Home" } };
    const [first, second] = await Promise.all([
      settings.compatibleThemeContent("layout", "layout", content),
      settings.compatibleThemeContent("layout", "layout", content),
    ]);
    assert.equal(posts.length, 1);
    assert.deepEqual(first, { settings: { title: "Home", ok: true } });
    assert.deepEqual(second, first);
    assert.notEqual(first, second);
    first.settings = { title: "changed" };
    const third = await settings.compatibleThemeContent("layout", "layout", content);
    assert.equal(posts.length, 1);
    assert.deepEqual(third, { settings: { title: "Home", ok: true } });
    await settings.compatibleThemeContent("layout", "layout", { settings: { title: "About" } });
    assert.equal(posts.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
  }
});

test("admin shell and module forms do not start a /_setting_ read", async () => {
  const sources = await Promise.all([
    "features/cms/theme/components/theme-setting-texts.tsx",
    "features/cms/theme/components/editor-module-sidebar.tsx",
    "features/cms/theme/store/editor-session.ts",
  ].map(async (file) => [file, await readFile(join(adminRoot, file), "utf8")] as const));
  const code = Object.fromEntries(sources.map(([file, source]) => [file, source.replace(/\/\*[\s\S]*?\*\//g, "")]));
  assert.equal(code["features/cms/theme/components/theme-setting-texts.tsx"].includes("loadThemeManifest"), false);
  assert.equal(code["features/cms/theme/components/theme-setting-texts.tsx"].includes("readThemeSettings"), false);
  assert.equal(code["features/cms/theme/components/editor-module-sidebar.tsx"].includes("loadThemeManifest"), false);
  assert.match(code["features/cms/theme/store/editor-session.ts"], /beginThemeManifest\(/);
});
