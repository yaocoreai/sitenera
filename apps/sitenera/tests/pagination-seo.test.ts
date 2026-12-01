import assert from "node:assert/strict";
import test from "node:test";
import { mockPage } from "@sitenera/demo/mock";
import { seoHead } from "@platform/theme/seo.ts";
import { paginationCopy } from "@service/features/cms/seo/pagination.ts";

test("localized pagination recipes apply only to subsequent list pages", () => {
  const recipe = {
    title: "{{ pagination.heading }} · Seite {{ pagination.number }}",
    description: "Seite {{ pagination.number }} mit {{ pagination.firstItemTitle }}",
  };
  const payload = { ...mockPage(), seoFields: { title: "Anwendungen" },
    seo: { title: "Übersicht", description: "Einstieg", pagination: recipe } };
  assert.equal(seoHead(payload).title, "Übersicht");
  assert.equal(seoHead({ ...payload, seoDocument: { pagination: { number: 1 } } }).description, "Einstieg");
  const head = seoHead({ ...payload, seoDocument: { pagination: { number: 3, heading: "Anwendungen", firstItemTitle: "Etiketten" } } });
  assert.equal(head.title, "Anwendungen · Seite 3");
  assert.equal(head.description, "Seite 3 mit Etiketten");
  assert.deepEqual(paginationCopy(payload.seo), recipe);
  assert.throws(() => paginationCopy({ pagination: { ...recipe, description: "Kein Platzhalter" } }), /pagination.number/);
});

test("pagination URL formats preserve collection paths, locale and filters", async () => {
  const { paginationFormat, paginationInput, paginationUrl, paginationPath } = await import("@platform/http/pagination-url.ts");
  assert.equal(paginationFormat({}), "query");
  for (const base of ["/blog", "/ja-jp/blog", "/", "/blog/page/2"]) {
    const collection = new URL(base + "?tag=latest#items", "https://example.org");
    for (const format of ["query", "path"] as const) {
      const url = paginationUrl(collection, 3, format);
      const input = paginationInput(url, base);
      assert.equal(input.pathname, base);
      assert.equal(input.searchParams.get("page"), "3");
      assert.equal(paginationUrl(input, 1, format).href, collection.href);
      assert.equal(url.hash, "#items");
    }
  }
  assert.equal(paginationPath("/blog/page/03"), undefined);
  const recipe = { title: "{{ pagination.number }}", description: "{{ pagination.number }}" };
  assert.deepEqual(paginationCopy({ pagination: { ...recipe, urlFormat: "path" } }), recipe);
  assert.throws(() => paginationCopy({ pagination: { ...recipe, urlFormat: "invalid" } }), /URL format/);
});

test("list routing validates filtered contents, preserves literal routes and reports temporary failures", async () => {
  const { loadVisitor } = await import("@platform/theme/visitor.ts");
  const { paginatedDocument } = await import("@platform/theme/pagination.ts");
  const { paginationRouteFormat } = await import("@platform/theme/pagination-route.ts");
  const { withPublicDocumentCapture } = await import("@platform/theme/document-capture.ts");
  const { queryPublicEntries } = await import("@platform/theme/call.ts");
  const { registerServiceRuntime } = await import("@platform/service/runtime-port.ts");
  const languages = ["en", "ja", "fr"];
  const hosts = languages.map(locale => ({ locale, host: locale + ".example.org" }));
  let unavailable: "page" | "list" | "alternate-probe" | "current-probe" | undefined;
  const collection = (origin: string, path: string) => {
    const locale = new URL(origin).hostname.split(".")[0]!;
    const page = mockPage({ path, locale, cache: "public", route: { baseUrl: origin }, seo: { pagination: { urlFormat: "path" } } });
    return { ...page, site: { ...page.site, defaultLocale: "en", supportedLocales: languages, localeRouting: "host" as const, localeHosts: hosts } };
  };
  registerServiceRuntime(async () => ({ async handle(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/cms-entry/query")) return { status: 503 };
    const origin = url.searchParams.get("origin")!;
    const path = url.searchParams.get("path")!;
    if (unavailable === "page" && path === "/blog" && origin.includes("ja.example")) return { status: 503 };
    if (path === "/blog/page/2" && url.searchParams.get("probe") === "pagination" && (
      (unavailable === "alternate-probe" && origin.includes("ja.example")) ||
      (unavailable === "current-probe" && origin.includes("en.example"))
    )) return { status: 503 };
    const exists = path === "/blog" || (path === "/blog/page/2" && origin.includes("fr.example"));
    const data = !url.searchParams.has("reason") && exists ? collection(origin, path)
      : { kind: "error", status: 404, reason: "no-page", cache: "no-store" };
    return { status: 200, result: { type: "json", data } };
  } }));
  const lists = (page: number, url: URL) => [{
    pageSize: 2,
    total: 5,
    itemIds: page <= 3 && !url.searchParams.has("empty") ? ["a"] : [],
    titles: ["A"],
    filtered: url.searchParams.has("empty") || url.searchParams.get("tag") === "test",
  }];
  const visit = async (url: string) => {
    const result = await loadVisitor(new Request(url), {}, async (payload, locals, page, input) => {
      if (input.searchParams.has("fail")) await queryPublicEntries(locals, {}, payload);
      return payload.route.path === "/blog" ? lists(page, input) : [];
    });
    return result instanceof Response ? [result.status, result.headers.get("location")] : [result.payload.status, result.payload.route?.path];
  };
  const english = "https://en.example.org/blog";
  for (const [suffix, pages, page] of [["", 3, undefined], ["/page/2", undefined, 2], ["/page/2?tag=test", undefined, undefined]] as const) {
    const address = new URL(english + suffix);
    await withPublicDocumentCapture(address, async capture => {
      await loadVisitor(new Request(address), {}, async (_payload, _locals, number, input) => lists(number, input));
      assert.equal(capture.paginationPages, pages);
      assert.equal(capture.paginationPage, page);
    }, false, undefined, true);
  }
  assert.equal((await visit(english + "?page=999"))[0], 404);
  assert.equal((await visit(english + "?page=2&page=3"))[0], 404);
  assert.equal((await visit(english + "/page/2?empty=1"))[0], 404);
  assert.equal((await visit(english + "?page=2&empty=1"))[0], 404);
  assert.equal((await visit(english + "?page=1&empty=1"))[0], 301);
  assert.equal((await visit(english + "/page/2?fail=1"))[0], 503);
  assert.deepEqual(await visit(english + "?page=2&tag=test"), [301, "/blog/page/2?tag=test"]);
  for (const { locale, host } of hosts) {
    const address = "https://" + host + "/blog";
    const filteredPage = locale === "fr" ? "?tag=test&page=2" : "/page/2?tag=test";
    for (const suffix of ["?tag=test", filteredPage, "?empty=1"]) {
      const view = await loadVisitor(new Request(address + suffix), {}, async (_payload, _locals, page, input) => lists(page, input));
      assert.ok(!(view instanceof Response) && view.payload.kind === "page");
      assert.equal(view.payload.status, 200);
      const head = seoHead(view.payload);
      assert.equal(head.canonical, address);
      assert.deepEqual(head.alternates, []);
      assert.equal(view.payload.seoDocument?.pagination, undefined);
    }
    const view = await loadVisitor(new Request(address), {}, async (_payload, _locals, page, input) => lists(page, input));
    assert.ok(!(view instanceof Response) && view.payload.kind === "page");
    const head = seoHead(view.payload);
    assert.equal(head.canonical, address);
    assert.equal(head.alternates.find(link => link.hreflang === locale)?.href, address);
  }
  assert.deepEqual(await visit("https://fr.example.org/blog/page/2"), [200, "/blog/page/2"]);
  assert.deepEqual(await visit("https://fr.example.org/blog?page=2"), [200, "/blog"]);
  for (const { locale, host } of hosts) {
    const origin = "https://" + host;
    const address = origin + (locale === "fr" ? "/blog?page=2" : "/blog/page/2");
    const payload = collection(origin, "/blog");
    assert.equal(await paginationRouteFormat(new URL(origin + "/blog"), 2, "path", {}), locale === "fr" ? "query" : "path");
    const head = await paginatedDocument(payload, new URL(address), {}, lists(2, new URL(address)), async (_p, _l, n, url) => lists(n, url));
    assert.equal(head?.urls?.canonical, address);
    assert.deepEqual(Object.fromEntries(head!.urls!.alternates.map(a => [a.hreflang, a.href])), {
      en: english + "/page/2", ja: "https://ja.example.org/blog/page/2", fr: "https://fr.example.org/blog?page=2", "x-default": english + "/page/2",
    });
  }
  for (const failure of ["page", "list", "alternate-probe", "current-probe", undefined] as const) {
    unavailable = failure;
    const address = english + (failure === "current-probe" ? "?page=2" : "/page/2");
    const view = await loadVisitor(new Request(address), {}, async (payload, locals, page, input) => {
      if (unavailable === "list" && payload.locale.code === "ja") await queryPublicEntries(locals, {}, payload);
      return lists(page, input);
    });
    assert.ok(!(view instanceof Response) && view.payload.kind === "page");
    assert.equal(view.payload.seoDocument?.urls?.canonical, address);
    assert.equal(view.payload.seoDocument?.urls?.alternates.some(link => link.hreflang === "ja"), !failure || failure === "current-probe");
    assert.equal(view.headers.get("x-cms-document-cache"), failure ? "no-store" : "public");
  }
});

test("a section declares a standard child list and filter parameters without a theme provider", async () => {
  const { standardSectionList } = await import("@platform/theme/standard-list.ts");
  const { registerServiceRuntime } = await import("@platform/service/runtime-port.ts");
  const entryId = crypto.randomUUID(), id = crypto.randomUUID();
  const page = { ...mockPage({ entryId }), childList: { moduleId: "products", moduleKey: "page", ids: [id] } };
  let reads = 0;
  registerServiceRuntime(async () => ({ async handle(request) {
    reads++;
    const body = await request.json();
    assert.deepEqual(body.listIds, [id]);
    return { status: 200, result: { type: "json", data: { items: [{ id, fields: { title: "Widget" }, page: { fullPath: "/widget" } }] } } };
  } }));
  const settings = { list: "children", limit: 1, filterParams: ["tag"] };
  const url = new URL("https://example.org/category");
  const result = await standardSectionList(page, settings, {}, 1, url);
  assert.ok("items" in result && result.items);
  assert.deepEqual(result.items.map(item => [item.id, item.title, item.href]), [[id, "Widget", "/widget"]]);
  url.searchParams.set("tag", "red");
  assert.equal((await standardSectionList(page, settings, {}, 1, url)).filtered, true);
  assert.equal(reads, 1);
});
