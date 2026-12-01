import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

test("SEO audit report", async (t) => {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { "@admin": adminRoot } },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
    esbuild: { jsx: "automatic" },
    plugins: [{
      name: "test-audit-sheet",
      enforce: "pre",
      load(id) {
        if (!id.endsWith("/common/shell/page-sheet.tsx")) return;
        return `
          import { createElement as h } from "react";
          export function PageSheet({ title, description, children }) {
            return h("section", { role: "dialog", "aria-label": title },
              h("p", null, description), children);
          }
        `;
      },
    }],
  });
  t.after(() => server.close());

  await t.test("renders the complete catalog with single findings before zero counts", async () => {
    const { AuditReport } = await server.ssrLoadModule("/features/cms/seo-audit/audit-report.tsx") as
      typeof import("../src/features/cms/seo-audit/audit-report.tsx");
    const checks = [
      { rule: "Site-only rule", count: 0, zeroStatus: "Site audit only" },
      { rule: "One URL", count: 1 },
      { rule: "Empty rule", count: 0 },
      { rule: "Three URLs", count: 3 },
      { rule: "Another single URL", count: 1 },
    ] as const;
    const html = renderToStaticMarkup(createElement(AuditReport, {
      agent: { id: "seo-audit", title: "SEO audit", source: checks, status: "loading", measured: false, complete: false, total: null },
      checks, score: null, progress: 0, scanned: 0, action: null, onSelect: () => {}, zeroStatus: "Pending",
    }));
    const dom = new JSDOM(html);
    try {
      const buttons = [...dom.window.document.querySelectorAll("button")];
      assert.deepEqual(buttons.map((button) => button.firstElementChild?.textContent), [
        "Three URLs", "One URL", "Another single URL", "Site-only rule", "Empty rule",
      ]);
      assert.match(buttons[3]!.textContent, /Site audit only/);
      assert.match(buttons[4]!.textContent, /Pending/);
    } finally {
      dom.window.close();
    }
  });

  await t.test("refreshes site evidence after rechecking and open details when the count changes", async (t) => {
    const { default: SeoAuditPanel } = await server.ssrLoadModule("/features/cms/seo-audit/page.tsx") as
      typeof import("../src/features/cms/seo-audit/page.tsx");
    let count = 1;
    let evidence = "Previous finding";
    let detailRequests = 0;
    const run = { id: "site-audit", state: "complete", pages: 1, scanned: 1, score: 100 };
    t.mock.method(globalThis, "fetch", async (url: URL, request?: RequestInit) => {
      if (url.pathname.endsWith("/overview")) {
        return Response.json({ data: { current: run, checks: [{ rule: "Missing title", count }] } });
      }
      if (url.pathname.endsWith("/recheck-url")) {
        assert.deepEqual(JSON.parse(String(request?.body)), { url: "https://example.test/about" });
        evidence = "Updated finding";
        return Response.json({ data: { url: "https://example.test/about" } });
      }
      assert.ok(url.pathname.endsWith("/details"));
      detailRequests++;
      const items = count ? [{
        ordinal: 0, url: "https://example.test/about", kind: "page",
        findings: [{ rule: "Missing title", evidence }],
      }] : [];
      return Response.json({ data: { run: { ...run, matched: count }, items } });
    });

    const { container, root, client } = mountAudit(t);
    const ruleButton = () => [...container.querySelectorAll("button")].find(
      (button) => button.firstElementChild?.textContent === "Missing title",
    );
    const detail = () => container.querySelector('[role="dialog"]');
    await act(() => root.render(createElement(QueryClientProvider, { client }, createElement(SeoAuditPanel))));
    await waitFor(() => Boolean(ruleButton()));
    assert.match(ruleButton()!.textContent, /1$/);
    await act(() => ruleButton()!.click());
    await waitFor(() => Boolean(detail()?.querySelector('a[href="https://example.test/about"]')));
    assert.match(detail()!.textContent, /Affected URLs: 1/);
    await act(() => detail()!.querySelector<HTMLButtonElement>('button[aria-label="Recheck"]')!.click());
    await waitFor(() => Boolean(detail()?.textContent.includes("Updated finding")));
    assert.doesNotMatch(detail()!.textContent, /Previous finding/);
    assert.match(detail()!.textContent, /Affected URLs: 1/);
    assert.match(ruleButton()!.textContent, /1$/);
    const previousDetailRequests = detailRequests;

    count = 0;
    await act(() => client.invalidateQueries({ queryKey: ["cms", "seo-audit", "overview"], exact: true }));
    await waitFor(() => Boolean(ruleButton()?.textContent.includes("Healthy")));
    await waitFor(() => Boolean(detail()?.textContent.includes("No findings")));
    assert.ok(detailRequests > previousDetailRequests);
    assert.match(detail()!.textContent, /Affected URLs: 0/);
    assert.equal(detail()!.querySelectorAll("a").length, 0);
  });

  for (const kind of ["module", "page"] as const) {
    await t.test(`keeps ${kind} rule counts and open details in sync after rechecking a URL`, async (t) => {
      const { SeoAuditButton } = await server.ssrLoadModule("/features/cms/seo-audit/entry-audit-sheet.tsx") as
        typeof import("../src/features/cms/seo-audit/entry-audit-sheet.tsx");
      const pageIds = kind === "module" ? ["first", "second"] : ["first"];
      const inspectedUrls: string[] = [];
      const urlFor = (pageId: string) => `https://example.test/${pageId}`;
      t.mock.method(globalThis, "fetch", async (url: URL, request?: RequestInit) => {
        if (url.pathname.endsWith("/overview")) {
          return Response.json({ data: {
            current: null, checks: ["Missing title", "Missing description"].map((rule) => ({ rule, count: 0 })),
          } });
        }
        if (url.pathname.endsWith("/cms-entry/list")) {
          assert.equal(kind, "module");
          assert.equal(url.searchParams.get("moduleId"), "test-module");
          return Response.json({ data: { total: pageIds.length, items: pageIds.map((id) => ({
            page: { id, status: "active", fullPath: `/${id}` },
          })) } });
        }
        if (url.pathname.endsWith("/versions")) {
          const pageId = url.searchParams.get("pageId")!;
          assert.ok(pageIds.includes(pageId));
          return Response.json({ data: [{ locale: "en", url: urlFor(pageId) }] });
        }
        assert.ok(url.pathname.endsWith("/inspect"));
        const input = JSON.parse(String(request?.body));
        assert.ok(pageIds.includes(input.pageId));
        assert.equal(input.url, urlFor(input.pageId));
        const previousInspections = inspectedUrls.filter((seen) => seen === input.url).length;
        inspectedUrls.push(input.url);
        return Response.json({ data: { status: 200, title: "", issues: [{
          rule: previousInspections >= 2 ? "Missing description" : "Missing title",
          evidence: previousInspections ? "Updated finding" : "Previous finding",
        }] } });
      });

      const { container, root, client } = mountAudit(t);
      const label = kind === "module" ? "Check module SEO" : "Check page SEO";
      const scope = kind === "module" ? { moduleId: "test-module" } : { pageId: "first" };
      const ruleButton = (rule: string) => [...container.querySelectorAll("button")].find(
        (button) => button.firstElementChild?.textContent === rule,
      );
      const detail = () => container.querySelector('[role="dialog"][aria-label="Missing title"]');
      await act(() => root.render(createElement(QueryClientProvider, { client },
        createElement(SeoAuditButton, { siteId: "site", label: "/first", ...scope }))));
      await act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === label)!.click());
      await waitFor(() => [...container.querySelectorAll("button")].some((button) => button.textContent === "Run audit again"));
      assert.equal(ruleButton("Missing title")?.lastElementChild?.previousElementSibling?.textContent, String(pageIds.length));
      await act(() => ruleButton("Missing title")!.click());
      assert.match(detail()!.textContent, new RegExp(`Affected URLs: ${pageIds.length}`));
      assert.equal(detail()!.querySelectorAll("tbody a").length, pageIds.length);
      const recheckButton = () => detail()!.querySelector<HTMLButtonElement>('button[aria-label^="Recheck"]')!;
      await act(() => recheckButton().click());
      await waitFor(() => Boolean(detail()?.textContent.includes("Updated finding") && !recheckButton().disabled));
      assert.match(detail()!.textContent, new RegExp(`Affected URLs: ${pageIds.length}`));
      assert.equal(detail()!.querySelectorAll("tbody a").length, pageIds.length);
      assert.equal(ruleButton("Missing title")?.lastElementChild?.previousElementSibling?.textContent, String(pageIds.length));
      const recheckedUrl = inspectedUrls.at(-1);
      await act(() => recheckButton().click());
      await waitFor(() => Boolean(ruleButton("Missing description")?.textContent.endsWith("1")));

      assert.equal(inspectedUrls.length, pageIds.length + 2);
      assert.equal(inspectedUrls.at(-1), recheckedUrl);
      assert.match(detail()!.textContent, new RegExp(`Affected URLs: ${pageIds.length - 1}`));
      assert.equal(detail()!.querySelectorAll("tbody a").length, pageIds.length - 1);
      assert.equal(detail()!.querySelector(`tbody a[href="${inspectedUrls.at(-1)}"]`), null);
      const expected = pageIds.length > 1 ? "1" : "No findings";
      assert.ok(ruleButton("Missing title")!.textContent.endsWith(expected));
    });
  }

  await t.test("scores required Product snippet findings and leaves recommendations advisory", async (t) => {
    const { SeoAuditButton } = await server.ssrLoadModule("/features/cms/seo-audit/entry-audit-sheet.tsx") as
      typeof import("../src/features/cms/seo-audit/entry-audit-sheet.tsx");
    const eligibility = "Review Product snippet eligibility";
    const recommendation = "Review Product snippet recommendations";
    const versions = [
      { locale: "en", url: "https://example.test/widget" },
      { locale: "ja", url: "https://example.test/ja/widget" },
    ];
    t.mock.method(globalThis, "fetch", async (url: URL, request?: RequestInit) => {
      if (url.pathname.endsWith("/overview")) {
        return Response.json({ data: {
          current: null, checks: [{ rule: eligibility, count: 0, review: false }, { rule: recommendation, count: 0, review: true }],
        } });
      }
      if (url.pathname.endsWith("/versions")) return Response.json({ data: versions });
      assert.ok(url.pathname.endsWith("/inspect"));
      const input = JSON.parse(String(request?.body));
      return Response.json({ data: { status: 200, title: "", issues: [{
        rule: input.url === versions[0]!.url ? eligibility : recommendation, evidence: "Product audit finding",
      }] } });
    });
    const { container, root, client } = mountAudit(t);
    await act(() => root.render(createElement(QueryClientProvider, { client },
      createElement(SeoAuditButton, { siteId: "site", label: "/widget", pageId: "first" }))));
    await act(() => [...container.querySelectorAll("button")].find(button => button.textContent === "Check page SEO")!.click());
    const ruleButton = (rule: string) => [...container.querySelectorAll("button")].find(button => button.firstElementChild?.textContent === rule);
    await waitFor(() => Boolean(ruleButton(recommendation)?.textContent?.includes("Review recommended")));
    assert.match(ruleButton(eligibility)!.textContent!, /Issues found/);
    assert.match(container.textContent!, /Issues: 1/);
    assert.ok([...container.querySelectorAll("span")].some(element => element.textContent === "50" && element.className.includes("text-destructive")));
  });

  await t.test("retains genuine inspection failures and drops versions that leave the scope", async (t) => {
    const { entryAuditKey, entryAuditQuery, rowFindings } = await server.ssrLoadModule("/features/cms/seo-audit/entry-audit.ts") as
      typeof import("../src/features/cms/seo-audit/entry-audit.ts");
    const version = (locale: string) => ({ locale, url: `https://example.test/${locale}/about` });
    t.mock.method(globalThis, "fetch", async (url: URL, request: RequestInit) => {
      if (url.pathname.endsWith("/versions")) {
        assert.equal(url.searchParams.get("pageId"), "test-page");
        return Response.json({ data: ["en", "ja", "ko"].map(version) });
      }
      assert.ok(url.pathname.endsWith("/inspect"));
      const input = JSON.parse(String(request.body));
      assert.equal(input.pageId, "test-page");
      if (input.url === version("ja").url) {
        return Response.json({ error: { code: "audit_outside_scope", message: "No eligible URL" } }, { status: 404 });
      }
      if (input.url === version("ko").url) {
        return Response.json({ error: { message: "Inspection unavailable" } }, { status: 503 });
      }
      return Response.json({ data: { status: 200, title: "About", issues: [] } });
    });

    const scope = { siteId: "site", pageId: "test-page", label: "/about" };
    const client = new QueryClient();
    try {
      const report = await client.fetchQuery({ queryKey: entryAuditKey(scope), queryFn: entryAuditQuery(scope) });
      assert.deepEqual(report.rows.map((row) => row.version?.locale), ["en", "ko"]);
      assert.deepEqual(report.rows.flatMap(rowFindings), [{ rule: "Request failed", evidence: "Inspection unavailable" }]);
    } finally {
      client.clear();
    }
  });
});

function mountAudit(t: TestContext) {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const environment = {
    window: dom.window as unknown as Window & typeof globalThis,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, Reflect.get(globalThis, key)]));
  Object.assign(globalThis, environment);
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  const client = new QueryClient();
  t.after(async () => {
    await act(() => root.unmount());
    client.clear();
    dom.window.close();
    Object.assign(globalThis, previous);
  });
  return { container, root, client };
}

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 2000;
  while (!condition() && Date.now() < deadline) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  }
  assert.ok(condition(), "Expected the audit report to update");
}
