import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { constants, createContext, runInContext } from "node:vm";
import { createSqliteDatabase, loadSqliteConstructor } from "../../../packages/platform/database/sqlite.ts";
import { adaptPublicPayload } from "../../../packages/platform/theme/adapt.ts";
import { documentRootAttributes } from "../../../packages/platform/theme/document-root.ts";
import { inlineErrorLog } from "../../../packages/platform/log/index.ts";
import { cmsEventId, cmsKernelScript, cmsPageContext, createCmsEventBus, emitCmsEvent, type CmsClient } from "../../../packages/platform/theme/cms-client.ts";
import { createCmsDevice } from "../../../packages/platform/theme/device.client.ts";
import { createCmsIdentity } from "../../../packages/platform/theme/identity.client.ts";
import { cmsConsentClient, consentResolvedEvent } from "../../../packages/platform/theme/consent-mode.ts";
import { sandboxSnippetSrcdoc } from "../../../packages/platform/theme/sandbox-frame.ts";
import { grantedConsent, injectionConsentVersion } from "../../../packages/platform/theme/refs.ts";
import { resolveDocumentInjections } from "../../../packages/platform/theme/document-injections.ts";
import { prepareDeferredDocumentInjections, serializeDeferredDocumentInjections } from "../../../packages/platform/theme/deferred-injections.ts";
import { forbiddenInjectionCode, forbiddenSubscriptionCode } from "../../admin/src/features/cms/injections/lib/injection.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsInjectionService } from "../../../packages/service/features/cms/injection/service.ts";
import { createCmsSiteService } from "../../../packages/service/features/cms/site/service.ts";
import { configTables } from "../../../packages/service/common/config/tables.ts";
import { cmsTables } from "../../../packages/service/features/cms/tables.ts";

describe("cms client event bus", () => {
  it("starts a deferred kernel with optional storage disabled and accepts a consent snapshot once", () => {
    const browser = Object.assign(new EventTarget(), { cms: undefined as CmsClient | undefined });
    const active = cmsConsentClient({ version: 4 }, "all.4");
    runInContext(cmsKernelScript(cmsPageContext({}), { consent: active, deferredConsent: true }), createContext({
      window: browser, crypto, URLSearchParams, location: { search: "" }, document: { querySelectorAll: () => [] },
    }));
    assert.ok(browser.cms);
    assert.equal(browser.cms.consent.mode.analytics_storage, "denied");
    assert.equal(browser.cms.consent.mode.ad_storage, "denied");
    browser.dispatchEvent(new CustomEvent(consentResolvedEvent, { detail: cmsConsentClient({ version: 4 }, "custom.4.analytics") }));
    assert.equal(browser.cms.consent.mode.analytics_storage, "granted");
    assert.equal(browser.cms.consent.mode.ad_storage, "denied");
    browser.dispatchEvent(new CustomEvent(consentResolvedEvent, { detail: active }));
    assert.equal(browser.cms.consent.mode.ad_storage, "denied");
  });

  it("delivers events after subscribe and replays matching history", () => {
    const bus = createCmsEventBus({
      url: "https://example.com/",
      path: "/",
      title: "Home",
      locale: "zh-cn",
      entryId: "entry-1",
      moduleKey: "page",
    });
    const seen: string[] = [];
    bus.event("page_view", { n: 1 });
    bus.subscribe("page_view", (event) => {
      seen.push(`history:${String(("n" in event.data ? event.data.n : undefined))}`);
    });
    bus.subscribe("form_submit", (event) => {
      seen.push(`live:${String("formId" in event.data ? event.data.formId : undefined)}`);
    });
    bus.event("form_submit", { formId: "form-1" });
    assert.deepEqual(seen, ["history:1", "live:form-1"]);
  });

  it("drops one registration when the same handler was subscribed twice", () => {
    const bus = createCmsEventBus();
    let calls = 0;
    const handler = () => {
      calls += 1;
    };
    const first = bus.subscribe("page_view", handler);
    bus.subscribe("page_view", handler);
    first();
    bus.event("page_view");
    assert.equal(calls, 1);
  });

  it("emitCmsEvent is safe when window.cms is missing", () => {
    emitCmsEvent("page_view");
  });

  it("gives each listener a frozen copy so one pixel cannot rewrite the next", () => {
    const bus = createCmsEventBus();
    const source = { formId: "form-1" };
    const seen: string[] = [];
    bus.subscribe("form_submit", (event) => {
      seen.push(String("formId" in event.data ? event.data.formId : undefined));
      try {
        (event.data as { formId: string }).formId = "rewritten";
      } catch {
        // strict mode rejects writes on a frozen copy
      }
    });
    bus.subscribe("form_submit", (event) => {
      seen.push(String("formId" in event.data ? event.data.formId : undefined));
    });
    bus.event("form_submit", source);
    source.formId = "later";
    bus.subscribe("form_submit", (event) => {
      seen.push(`replay:${String("formId" in event.data ? event.data.formId : undefined)}`);
    });
    assert.deepEqual(seen, ["form-1", "form-1", "replay:form-1"]);
  });

  it("logs a subscriber failure as one readable line", () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (message?: unknown) => { lines.push(String(message)); };
    try {
      const bus = createCmsEventBus();
      bus.subscribe("page_view", () => { throw new Error("subscriber failed"); });
      bus.event("page_view");
      bus.event("lead");
      bus.subscribe("lead", () => { throw "replay failed"; });
    } finally {
      console.error = original;
    }
    const visible = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
    assert.match(visible(lines[0] ?? ""), /^\d{2}:\d{2}:\d{2} \[theme \/ cms-subscribe\] subscriber failed$/);
    assert.match(visible(lines[1] ?? ""), /^\d{2}:\d{2}:\d{2} \[theme \/ cms-subscribe\] replay failed$/);
    const kernel = cmsKernelScript(cmsPageContext({}));
    const statement = inlineErrorLog({ module: "theme", feature: "cms-subscribe" });
    assert.equal(kernel.split(statement).length, 3);
  });

  it("delivers an in-flight event once to a subscriber registered during that emit", () => {
    const bus = createCmsEventBus();
    let inner = 0;
    bus.subscribe("page_view", () => {
      bus.subscribe("page_view", () => {
        inner += 1;
      });
    });
    bus.event("page_view");
    assert.equal(inner, 1);

    const replay = createCmsEventBus();
    replay.event("page_view");
    let deliveries = 0;
    replay.subscribe("page_view", () => {
      deliveries += 1;
      if (deliveries === 1) replay.event("page_view");
    });
    assert.equal(deliveries, 2);
  });

  it("kernel script copies event data before listeners run", () => {
    const sandbox: {
      window: { cms?: { event: (name: string, data?: Record<string, unknown>) => void; subscribe: (name: string, handler: (event: { data: { formId?: string } }) => void) => () => void } };
      console: Console;
      crypto: Crypto;
      Date: DateConstructor;
      URLSearchParams: typeof URLSearchParams;
      Object: typeof Object;
      location: { search: string };
    } = {
      window: {},
      console,
      crypto,
      Date,
      URLSearchParams,
      Object,
      location: { search: "" },
    };
    runInContext(cmsKernelScript(cmsPageContext({})), createContext(sandbox));
    const cms = sandbox.window.cms;
    assert.ok(cms);
    const seen: string[] = [];
    cms.subscribe("form_submit", (event) => {
      seen.push(String("formId" in event.data ? event.data.formId : undefined));
      try {
        event.data.formId = "rewritten";
      } catch {
        // frozen copy
      }
    });
    cms.subscribe("form_submit", (event) => {
      seen.push(String("formId" in event.data ? event.data.formId : undefined));
    });
    const source = { formId: "form-1" };
    cms.event("form_submit", source);
    source.formId = "later";
    cms.subscribe("form_submit", (event) => {
      seen.push(`replay:${String("formId" in event.data ? event.data.formId : undefined)}`);
    });
    assert.deepEqual(seen, ["form-1", "form-1", "replay:form-1"]);
    let inner = 0;
    cms.subscribe("page_view", () => {
      cms.subscribe("page_view", () => {
        inner += 1;
      });
    });
    cms.event("page_view");
    assert.equal(inner, 1);
    let calls = 0;
    const handler = () => {
      calls += 1;
    };
    const first = cms.subscribe("unsubscribe_probe", handler);
    cms.subscribe("unsubscribe_probe", handler);
    first();
    cms.event("unsubscribe_probe");
    assert.equal(calls, 1);
    const installed = sandbox.window.cms;
    assert.ok(installed);
    assert.equal(Reflect.set(sandbox.window, "cms", { event() {}, subscribe() {}, context: {} }), false);
    assert.equal(sandbox.window.cms, installed);
    let delivered = 0;
    installed.subscribe("locked_bus", () => {
      delivered += 1;
    });
    installed.event("locked_bus");
    assert.equal(delivered, 1);
    let inherited = 0;
    installed.subscribe("toString", () => {
      inherited += 1;
    });
    installed.event("toString");
    assert.equal(inherited, 1);
  });

  it("keeps the kernel when randomUUID throws", () => {
    const sandbox: {
      window: { cms?: { pageViewId: string; event: (name: string, data?: Record<string, unknown>, id?: string) => string } };
      console: Console;
      crypto: { randomUUID: () => string };
      Date: DateConstructor;
      Math: Math;
      URLSearchParams: typeof URLSearchParams;
      Object: typeof Object;
      location: { search: string };
    } = {
      window: {},
      console,
      crypto: { randomUUID: () => { throw new Error("unavailable"); } },
      Date,
      Math,
      URLSearchParams,
      Object,
      location: { search: "" },
    };
    runInContext(cmsKernelScript(cmsPageContext({ path: "/pricing" })), createContext(sandbox));
    const cms = sandbox.window.cms;
    assert.ok(cms);
    assert.match(cms.pageViewId, /^[A-Za-z0-9-]{8,80}$/);
    assert.equal(cms.event("form_submit", { formId: "form-1" }, "11111111-1111-4111-8111-111111111111"), "11111111-1111-4111-8111-111111111111");
  });
});

describe("document injection resolution", () => {
  const injections = [
    {
      id: "a",
      sortOrder: 1,
      requiredConsent: ["analytics"],
      snippets: [{ placement: "head-end", code: "<script>ga()</script>" }],
      subscriptions: [{ code: 'cms.subscribe("form_submit", function(){})' }],
    },
    {
      id: "b",
      sortOrder: 0,
      requiredConsent: [],
      snippets: [{ placement: "body-end", code: "<script>necessary()</script>" }],
      subscriptions: [],
    },
  ];

  it("keeps necessary snippets without consent and gates optional ones", () => {
    const denied = resolveDocumentInjections(injections, undefined, 1);
    assert.deepEqual(denied.snippetsByPlacement["body-end"], [{ code: "<script>necessary()</script>", sandbox: false }]);
    assert.deepEqual(denied.snippetsByPlacement["head-end"], []);
    assert.deepEqual(denied.subscriptions, []);

    const allowed = resolveDocumentInjections(injections, "all.1", 1);
    assert.deepEqual(allowed.snippetsByPlacement["head-end"], [{ code: "<script>ga()</script>", sandbox: false }]);
    assert.equal(allowed.subscriptions.length, 1);
    assert.match(allowed.subscriptions[0] ?? "", /form_submit/);
  });

  it("treats missing subscriptions as empty", () => {
    const resolved = resolveDocumentInjections(
      [{ id: "legacy", sortOrder: 0, requiredConsent: [], snippets: [{ placement: "head-end", code: "x" }] }],
      undefined,
      1,
    );
    assert.deepEqual(resolved.subscriptions, []);
    assert.deepEqual(resolved.snippetsByPlacement["head-end"], [{ code: "x", sandbox: false }]);
  });

  it("keeps subscription order by sortOrder while gating consented records", () => {
    const rows = [
      {
        id: "late",
        sortOrder: 2,
        requiredConsent: [],
        snippets: [{ placement: "head-end", code: "late" }],
        subscriptions: [{ code: "sub-late" }],
      },
      {
        id: "gated",
        sortOrder: 1,
        requiredConsent: ["analytics"],
        snippets: [{ placement: "head-end", code: "gated" }],
        subscriptions: [{ code: "sub-gated" }],
      },
      {
        id: "early",
        sortOrder: 0,
        requiredConsent: [],
        snippets: [{ placement: "head-start", code: "early" }],
        subscriptions: [{ code: "sub-early" }],
      },
    ];
    const denied = resolveDocumentInjections(rows, undefined, 1);
    assert.deepEqual(denied.subscriptions, ["sub-early", "sub-late"]);
    assert.deepEqual(denied.snippetsByPlacement["head-end"], [{ code: "late", sandbox: false }]);
    const allowed = resolveDocumentInjections(rows, "all.1", 1);
    assert.deepEqual(allowed.subscriptions, ["sub-early", "sub-gated", "sub-late"]);
    assert.deepEqual(allowed.snippetsByPlacement["head-end"], [{ code: "gated", sandbox: false }, { code: "late", sandbox: false }]);
  });

  it("does not grant optional injections when the consent book is inactive", () => {
    assert.equal(injectionConsentVersion({ version: 3 }), 3);
    assert.equal(injectionConsentVersion({ enabled: false, version: 3 }), 3);
    assert.equal(injectionConsentVersion(null), 0);
    assert.equal(grantedConsent("all.0", 0).size, 0);
    assert.equal(grantedConsent("all.3", injectionConsentVersion(null)).size, 0);
    const resolved = resolveDocumentInjections(injections, "all.3", injectionConsentVersion(null));
    assert.deepEqual(resolved.snippetsByPlacement["head-end"], []);
    assert.deepEqual(resolved.subscriptions, []);
    assert.deepEqual(resolved.snippetsByPlacement["body-end"], [{ code: "<script>necessary()</script>", sandbox: false }]);
    for (const requiredConsent of [null, "analytics", [1]]) {
      const blocked = resolveDocumentInjections(
        [{ sortOrder: 0, requiredConsent, snippets: [{ placement: "head-end", code: "gated" }], subscriptions: [{ code: "sub" }] }],
        "all.1",
        1,
      );
      assert.deepEqual(blocked.snippetsByPlacement["head-end"], [], JSON.stringify(requiredConsent));
      assert.deepEqual(blocked.subscriptions, []);
    }
    const omitted = resolveDocumentInjections(
      [{ sortOrder: 0, snippets: [{ placement: "head-end", code: "necessary" }], subscriptions: [] }],
      undefined,
      1,
    );
    assert.deepEqual(omitted.snippetsByPlacement["head-end"], [{ code: "necessary", sandbox: false }]);
    const view = readFileSync(join(import.meta.dirname, "../../../packages/platform/theme/document-injections.astro"), "utf8");
    assert.match(view, /injectionConsentVersion\(props\.payload\.consent\)/);
  });
});

describe("theme success-path cms emits", () => {

  it("copies preview only when the public payload says the ticket was accepted", () => {
    const accepted = adaptPublicPayload({
      kind: "page",
      status: 200,
      path: "/",
      cache: "no-store",
      preview: true,
      injections: [],
    } as never);
    assert.equal(accepted.kind, "page");
    if (accepted.kind === "page") {
      assert.equal(accepted.preview, true);
      assert.equal(accepted.previewTicket, undefined);
    }
    const stamped = adaptPublicPayload({
      kind: "page",
      status: 200,
      path: "/",
      cache: "no-store",
      preview: true,
      previewTicket: "11111111-1111-4111-8111-111111111111",
      injections: [],
    } as never);
    assert.equal(stamped.kind, "page");
    if (stamped.kind === "page") assert.equal(stamped.previewTicket, "11111111-1111-4111-8111-111111111111");
    const forged = adaptPublicPayload({
      kind: "page",
      status: 200,
      path: "/",
      cache: "public",
      previewTicket: "11111111-1111-4111-8111-111111111111",
      injections: [],
    } as never);
    assert.equal(forged.kind, "page");
    if (forged.kind === "page") assert.equal(forged.previewTicket, undefined);
    const published = adaptPublicPayload({
      kind: "page",
      status: 200,
      path: "/",
      cache: "public",
      injections: [],
    } as never);
    assert.equal(published.kind, "page");
    if (published.kind === "page") assert.equal(published.preview, undefined);
    const error = adaptPublicPayload({
      kind: "error",
      status: 404,
      reason: "no-template",
      cache: "no-store",
      siteId: "11111111-1111-4111-8111-111111111111",
      locale: "en",
      preview: true,
    } as never);
    assert.equal(error.kind, "error");
    if (error.kind === "error") assert.equal(error.preview, true);
  });
});

describe("theme layout injection order", () => {
  it("serializes supported deferred scripts in execution order without putting executable markup in JSON", () => {
    const plan = prepareDeferredDocumentInjections([
      { sortOrder: 1, requiredConsent: [], snippets: [{ placement: "head-start", code: "<script>boot()</script>" }] },
      { sortOrder: 3, requiredConsent: ["analytics", "marketing"], snippets: [{ placement: "head-end", code: "<script async src=\"/metric.js\"></script>" }] },
      { sortOrder: 2, requiredConsent: ["analytics"], subscriptions: [{ code: "cms.subscribe('page_view', report)" }],
        snippets: [{ placement: "head-end", code: "<script>first()</script>" },
          { placement: "body-end", sandbox: true, code: '<img src="/pixel" alt="">' }] },
    ]);
    assert.ok(plan);
    assert.deepEqual(plan.map(step => step.placement), ["subscription", "head-end", "head-end", "body-end"]);
    assert.deepEqual(plan.map(step => step.requires), [["analytics"], ["analytics"], ["analytics", "marketing"], ["analytics"]]);
    const serialized = serializeDeferredDocumentInjections(plan);
    assert.doesNotMatch(serialized, /</);
    assert.deepEqual(JSON.parse(serialized), plan);
  });

  it("keeps parser-dependent or interleaved injections on the existing rendering path", () => {
    const snippet = (code: string, requiredConsent: string[] = ["analytics"], placement = "head-end") =>
      ({ snippets: [{ code, placement }], requiredConsent });
    assert.equal(prepareDeferredDocumentInjections([snippet('<script src="/blocking.js"></script>')]), undefined);
    assert.equal(prepareDeferredDocumentInjections([snippet('<img src="/pixel" alt="">')]), undefined);
    const optional = snippet("<script>optional()</script>");
    assert.equal(prepareDeferredDocumentInjections([optional, snippet("<script>later()</script>", [])]), undefined);
    assert.equal(prepareDeferredDocumentInjections([snippet("<script>later()</script>", [], "body-start"), optional]), undefined);
  });
});

describe("injection cache invalidation wiring", () => {
  it("refreshes site injections hot cache on create, update, and delete", () => {
    const controller = readFileSync(
      join(import.meta.dirname, "../../../packages/service/features/cms/injection/controller.ts"),
      "utf8",
    );
    for (const action of ["create", "update", "delete"]) {
      const handler = controller.match(new RegExp(`export async function ${action}Injection\\([^\\n]*\\) \\{([\\s\\S]*?)\\n\\}`));
      assert.match(handler?.[1] ?? "", /await publishInjectionChange\(ctx\.app\)/);
    }
    const publication = controller.match(/async function publishInjectionChange\([^\n]*\) \{([\s\S]*?)\n\}/);
    assert.match(publication?.[1] ?? "", /await refreshInjectionsCache\([^\n]+\)[\s\S]*await requestSiteHtmlPublication\(app\)/);
  });

  it("filters public injections by domain before dropping domainId", () => {
    const page = readFileSync(
      join(import.meta.dirname, "../../../packages/service/features/cms/page/service.ts"),
      "utf8",
    );
    assert.match(page, /row\.domainId === null \|\| row\.domainId === host\.domainId/);
    assert.doesNotMatch(page, /\bcapi\b/);
    assert.doesNotMatch(page, /accessToken/);
  });
});

describe("injection code policy sync", () => {
  it("keeps admin guards aligned with service create rules", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-inj-policy-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
    database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables]));
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "USD",
      domains: [{ host: "policy.example", canonicalPolicy: "independent" }],
    });
    const injections = createCmsInjectionService(database);
    const samples = [
      { kind: "snippet" as const, code: "<script>window.x=1</script>" },
      { kind: "snippet" as const, code: "<body>nope</body>" },
      { kind: "snippet" as const, code: "<head/>" },
      { kind: "snippet" as const, code: "<head\u0000/>" },
      { kind: "snippet" as const, code: "<header>ok</header>" },
      { kind: "snippet" as const, code: "document.write(1)" },
      { kind: "snippet" as const, code: "document.write/**/(1)" },
      { kind: "snippet" as const, code: "document./*x*/write(1)" },
      { kind: "snippet" as const, code: "document./**/writeln(1)" },
      { kind: "snippet" as const, code: "document.//x\nwrite(1)" },
      { kind: "snippet" as const, code: "document[\"write\"](1)" },
      { kind: "snippet" as const, code: "document[`write`](1)" },
      { kind: "snippet" as const, code: "document[/*x*/\"write\"](1)" },
      { kind: "snippet" as const, code: "document[//x\n\"write\"](1)" },
      { kind: "snippet" as const, code: "document . write (1)" },
      { kind: "snippet" as const, code: "document?.write(1)", blocked: true },
      { kind: "snippet" as const, code: "document?.writeln(1)", blocked: true },
      { kind: "snippet" as const, code: "document ?. write(1)", blocked: true },
      { kind: "snippet" as const, code: "document?.[\"write\"](1)", blocked: true },
      { kind: "snippet" as const, code: "document?.[`writeln`](1)", blocked: true },
      { kind: "snippet" as const, code: "document?.//x\nwrite(1)", blocked: true },
      { kind: "snippet" as const, code: "with(document)write(1)" },
      { kind: "snippet" as const, code: "with ( window.document ) writeln(1)" },
      { kind: "snippet" as const, code: "with(self.document)write(1)" },
      { kind: "snippet" as const, code: "with(/*x*/document)write(1)" },
      { kind: "snippet" as const, code: "with(//x\ndocument)write(1)" },
      { kind: "snippet" as const, code: "document.writeln(1)" },
      { kind: "snippet" as const, code: "<script src=\"//www.example.com/ok.js\"></script>" },
      { kind: "subscription" as const, code: "cms.subscribe(\"a\", function () {})" },
      { kind: "subscription" as const, code: "document.writeln(1)" },
      { kind: "subscription" as const, code: "<script>cms.subscribe(\"a\", function () {})" },
      { kind: "subscription" as const, code: "ok<script" },
      { kind: "subscription" as const, code: "cms.subscribe(\"a\", function () {</script>})" },
    ];
    for (const sample of samples) {
      const adminForbidden =
        sample.kind === "snippet" ? forbiddenInjectionCode(sample.code) : forbiddenSubscriptionCode(sample.code);
      let serviceRejected = false;
      try {
        await injections.create(site.id, {
          snippets:
            sample.kind === "snippet"
              ? [{ placement: "head-end", code: sample.code.startsWith("<") ? sample.code : `<script>${sample.code}</script>` }]
              : [{ placement: "head-end", code: "<script>window.ok=1</script>" }],
          subscriptions: sample.kind === "subscription" ? [{ code: sample.code }] : [],
          requiredConsent: [],
        });
      } catch {
        serviceRejected = true;
      }
      assert.equal(
        adminForbidden,
        serviceRejected,
        `${sample.kind} policy drift for ${JSON.stringify(sample.code)}`,
      );
      if ("blocked" in sample) assert.equal(adminForbidden, true, JSON.stringify(sample.code));
    }
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("keeps the same injection policy regex literals in admin and service", () => {
    const admin = readFileSync(
      join(import.meta.dirname, "../../admin/src/features/cms/injections/lib/injection.ts"),
      "utf8",
    );
    const service = readFileSync(
      join(import.meta.dirname, "../../../packages/service/features/cms/injection/service.ts"),
      "utf8",
    );
    const needles = [
      String.raw`.replace(/\/\*[\s\S]*?\*\//g, " ")`,
      String.raw`/<\/?(?:html|head|body)(?![a-z])/i`,
      String.raw`/document(?:\s|\/\/[^\n]*\n)*(?:\?\.|\.)(?:\s|\/\/[^\n]*\n)*write(?:ln)?\b/i`,
      "/document(?:\\s|\\/\\/[^\\n]*\\n)*(?:\\?\\.(?:\\s|\\/\\/[^\\n]*\\n)*)?\\[(?:\\s|\\/\\/[^\\n]*\\n)*['\"`]write(?:ln)?['\"`](?:\\s|\\/\\/[^\\n]*\\n)*\\]/i",
      String.raw`/\bwith(?:\s|\/\/[^\n]*\n)*\(/i`,
      String.raw`/<script/i`,
      String.raw`/<\/script/i`,
    ];
    for (const needle of needles) {
      assert.ok(admin.includes(needle), `admin missing ${needle}`);
      assert.ok(service.includes(needle), `service missing ${needle}`);
    }
  });
});

describe("consent mode, sandbox pixels, and client sessions", () => {
  it("publishes Consent Mode from the granted purposes and keeps an inactive book open", () => {
    const denied = cmsConsentClient({ enabled: true, version: 2 }, undefined);
    assert.equal(denied.active, true);
    assert.equal(denied.mode.analytics_storage, "denied");
    assert.equal(denied.mode.ad_storage, "denied");
    assert.equal(denied.mode.security_storage, "granted");
    const allowed = cmsConsentClient({ enabled: true, version: 2 }, "all.2");
    assert.equal(allowed.choice, "all");
    assert.equal(allowed.mode.analytics_storage, "granted");
    assert.equal(allowed.mode.ad_user_data, "granted");
    assert.equal(allowed.mode.functionality_storage, "granted");
    const inactive = cmsConsentClient(null, undefined);
    assert.equal(inactive.active, false);
    assert.equal(inactive.mode.ad_storage, "granted");
  });

  it("unifies identity and keeps conversion calls on the locked cms object", async () => {
    const calls: { url: string; init: { method?: string; body?: string } }[] = [];
    let guest = false;
    let member = false;
    let unavailable = false;
    const sandbox: {
      window: {
        cms?: CmsClient;
        addEventListener?: (type: string, handler: (event: { data: unknown; source: unknown }) => void) => void;
      };
      console: Console;
      crypto: Crypto;
      Date: DateConstructor;
      URLSearchParams: typeof URLSearchParams;
      Object: typeof Object;
      Promise: PromiseConstructor;
      JSON: JSON;
      fetch: (url: string, init: { method?: string; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
      location: { search: string };
      document: { querySelectorAll: (selector: string) => { contentWindow: { postMessage: (data: unknown) => void } }[] };
    } = {
      window: {},
      console,
      crypto,
      Date,
      URLSearchParams,
      Object,
      Promise,
      JSON,
      fetch: (url, init) => {
        calls.push({ url, init });
        if (url.endsWith("guest-session/create")) guest = true;
        if (url.endsWith("member-session/create")) member = true;
        if (url.endsWith("member-session/delete")) member = false;
        const ok = !unavailable;
        return Promise.resolve({ ok, status: ok ? 200 : 503, json: async () => ({ data: { sessions: { guest, member } } }) });
      },
      location: { search: "" },
      document: { querySelectorAll: () => [] },
    };
    const active = cmsConsentClient({ enabled: true, version: 4 }, "necessary.4");
    runInContext(cmsKernelScript(cmsPageContext({ path: "/pricing" }), { consent: active }), createContext(sandbox));
    const cms = sandbox.window.cms;
    assert.ok(cms);
    assert.equal(cms.consent.mode.analytics_storage, "denied");
    assert.equal("dataLayer" in sandbox.window, false);
    assert.equal(calls.length, 0);
    assert.equal("guest" in cms, false);
    assert.equal("member" in cms, false);
    assert.equal((await cms.identity.read()).kind, "anonymous");
    const states: string[] = [];
    const unsubscribe = cms.identity.subscribe(state => states.push(state.kind));
    const [first, second] = await Promise.all([cms.identity.ensureGuest(), cms.identity.ensureGuest()]);
    assert.equal(first.kind, "guest");
    assert.equal(second.kind, "guest");
    assert.equal((await cms.identity.ensureGuest()).kind, "guest");
    assert.equal(calls.filter(call => call.url.endsWith("guest-session/create")).length, 1);
    const signedIn = await cms.identity.signIn({ identifier: "site-user", password: "test-password", verificationTicket: "test-ticket" });
    assert.equal(signedIn.kind, "member");
    assert.equal(signedIn.sessions?.guest, true);
    assert.equal((await cms.identity.signOut("member")).kind, "guest");
    unavailable = true;
    assert.equal((await cms.identity.read()).kind, "unknown");
    await assert.rejects(() => cms.identity.ensureGuest());
    assert.equal(calls.filter(call => call.url.endsWith("guest-session/create")).length, 1);
    unsubscribe();
    unavailable = false;
    await cms.identity.read();
    assert.deepEqual(states, ["anonymous", "guest", "member", "guest", "unknown"]);
    const identityCalls = calls.length;
    assert.match(cms.pageViewId, /^[A-Za-z0-9-]{8,80}$/);
    let seenId = "";
    cms.event("form_submit", { formId: "form-1" }, "11111111-1111-4111-8111-111111111111");
    cms.subscribe("form_submit", (event) => {
      seenId = event.id;
      assert.partialDeepStrictEqual(event.data, { formId: "form-1" });
      assert.equal("eventId" in event.data, false);
    });
    assert.equal(seenId, "11111111-1111-4111-8111-111111111111");
    assert.equal(cms.event("page_view", {}, cms.pageViewId), cms.pageViewId);
    assert.notEqual(cms.event("page_view", {}, "bad"), "bad");
    assert.equal(calls.length, identityCalls);
    assert.equal(Reflect.set(sandbox.window, "cms", {}), false);
  });

  it("loads device identification only for an explicitly granted purpose", async () => {
    let cookie = "cms-consent=all.3";
    let loads = 0;
    const device = createCmsDevice({ url: "/assets/fingerprint.js", consentVersion: 4 }, async url => {
      assert.equal(url, "/assets/fingerprint.js");
      loads++;
      return { default: { load: async options => {
        assert.equal(options.monitoring, false);
        return { get: async () => ({ visitorId: "device-hash" }) };
      } } };
    }, () => cookie);
    assert.equal(await device.fingerprint("analytics"), null);
    assert.equal(loads, 0);
    cookie = "other=test; cms-consent=custom.4.analytics%2Bpreferences";
    assert.equal(await device.fingerprint("marketing"), null);
    assert.deepEqual(await Promise.all([device.fingerprint("analytics"), device.fingerprint("analytics")]), ["device-hash", "device-hash"]);
    assert.equal(loads, 1);
    cookie = "cms-consent=custom.4.preferences";
    assert.equal(await device.fingerprint("analytics"), null);
    assert.equal(await device.fingerprint("preferences"), "device-hash");
    assert.equal(loads, 1);
  });

  it("exposes device identification on the current page after granting consent", async () => {
    const window: { cms?: CmsClient } = {};
    const document = { cookie: "", querySelectorAll: () => [] };
    const preview: { cms?: CmsClient } = {};
    const device = {
      url: "data:text/javascript,export default {load:async()=>({get:async()=>({visitorId:'fixture'})})}",
      consentVersion: 4,
    };
    const page = cmsPageContext({});
    const sandbox = { window, document, crypto, location: { search: "" } };
    const options = { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER };
    runInContext(cmsKernelScript(page, { device }), createContext(sandbox), options);
    assert.ok(window.cms);
    assert.equal(await window.cms.device.fingerprint("analytics"), null);
    document.cookie = "cms-consent=custom.4.analytics";
    assert.equal(await window.cms.device.fingerprint("analytics"), "fixture");
    runInContext(cmsKernelScript(page, { device, preview: true }), createContext({ ...sandbox, window: preview }), options);
    assert.ok(preview.cms);
    assert.equal(await preview.cms.device.fingerprint("analytics"), null);
  });

  it("stops fingerprint collection if consent is withdrawn during loading", async () => {
    let cookie = "cms-consent=all.4";
    let finishImport: (() => void) | undefined;
    let reads = 0;
    const device = createCmsDevice({ url: "/assets/fp.js", consentVersion: 4 }, async () => {
      await new Promise<void>(resolve => { finishImport = resolve; });
      return { default: { load: async () => ({ get: async () => {
        reads++;
        return { visitorId: "device" };
      } }) } };
    }, () => cookie);
    const fingerprint = device.fingerprint("analytics");
    cookie = "cms-consent=necessary.4";
    finishImport?.();
    assert.equal(await fingerprint, null);
    assert.equal(reads, 0);
  });

  it("completes a concurrent fingerprint request whose purpose remains granted", async () => {
    let cookie = "cms-consent=all.4";
    let finishImport: (() => void) | undefined;
    let loads = 0;
    let reads = 0;
    const device = createCmsDevice({ url: "/assets/fp.js", consentVersion: 4 }, async () => {
      if (++loads === 1) await new Promise<void>(resolve => { finishImport = resolve; });
      return { default: { load: async () => ({ get: async () => {
        reads++;
        return { visitorId: "device" };
      } }) } };
    }, () => cookie);
    const analytics = device.fingerprint("analytics");
    const preferences = device.fingerprint("preferences");
    cookie = "cms-consent=custom.4.preferences";
    finishImport?.();
    assert.deepEqual(await Promise.all([analytics, preferences]), [null, "device"]);
    assert.equal(reads, 1);
  });

  it("reuses the visitor session when two tabs establish it concurrently", async () => {
    let guest = false;
    let creates = 0;
    let queue = Promise.resolve();
    const locks = {
      request<T>(name: string, optionsOrCallback: LockOptions | LockGrantedCallback<T>, callback?: LockGrantedCallback<T>) {
        const task = typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
        assert.ok(task);
        const result = queue.then(async () => await task({ name, mode: "exclusive" }));
        queue = result.then(() => {}, () => {});
        return result;
      },
    };
    const request = async (_method: string, url: string) => {
      if (url.endsWith("guest-session/create")) {
        creates++;
        guest = true;
      }
      return { ok: true, status: 200, data: { data: { sessions: { guest, member: false } } } };
    };
    const a = createCmsIdentity(request, () => {}, false, locks);
    const b = createCmsIdentity(request, () => {}, false, locks);
    const states = await Promise.all([a.ensureGuest(), b.ensureGuest()]);
    assert.deepEqual(states.map(state => state.kind), ["guest", "guest"]);
    assert.equal(creates, 1);
  });

  it("replays host events into a sandbox frame and ignores other origins", () => {
    const posted: unknown[] = [];
    const frame = { contentWindow: { postMessage: (data: unknown) => posted.push(data) } };
    let listener: ((event: { data: unknown; source: unknown }) => void) | undefined;
    const sandbox = {
      window: {
        addEventListener: (_type: string, handler: (event: { data: unknown; source: unknown }) => void) => {
          listener = handler;
        },
      },
      console,
      crypto,
      Date,
      URLSearchParams,
      Object,
      location: { search: "" },
      document: {
        querySelectorAll: (selector: string) => selector.includes("cms-sandbox") ? [frame] : [],
      },
    };
    runInContext(cmsKernelScript(cmsPageContext({})), createContext(sandbox));
    const cms = (sandbox.window as { cms?: { event: (name: string, data?: Record<string, unknown>) => string; subscribe: (name: string, handler: (event: { id: string; data: { formId?: string } }) => void) => void } }).cms;
    assert.ok(cms);
    sandbox.location.search = "?utm_source=newsletter&utm_medium=email&utm_campaign=spring";
    cms.event("page_view", {});
    assert.equal((posted[0] as { type?: string; campaign?: { source?: string; medium?: string; campaign?: string } }).type, "event");
    assert.equal((posted[0] as { campaign?: { source?: string } }).campaign?.source, "newsletter");
    assert.equal((posted[0] as { campaign?: { medium?: string } }).campaign?.medium, "email");
    assert.equal((posted[0] as { campaign?: { campaign?: string } }).campaign?.campaign, "spring");
    posted.length = 0;
    listener?.({ data: { source: "cms-sandbox", type: "ready" }, source: frame.contentWindow });
    assert.equal((posted[0] as { name?: string }).name, "page_view");
    assert.equal((posted[0] as { campaign?: { source?: string } }).campaign?.source, "newsletter");
    let leads = 0;
    let leadId = "";
    cms.subscribe("chat_lead", (event) => {
      leads += 1;
      leadId = event.id;
      assert.equal(event.data.formId, "card");
    });
    listener?.({ data: { source: "cms-sandbox", type: "event", name: "chat_lead", id: "11111111-1111-4111-8111-111111111111", data: { formId: "card" } }, source: frame.contentWindow });
    listener?.({ data: { source: "cms-sandbox", type: "event", name: "chat_lead", data: { formId: "nope" } }, source: {} });
    assert.equal(leads, 1);
    assert.equal(leadId, "11111111-1111-4111-8111-111111111111");
    const srcdoc = sandboxSnippetSrcdoc("<script>pixel()</script>", {
      page: cmsPageContext({ path: "/pricing" }),
      consent: cmsConsentClient(undefined, undefined),
    });
    assert.match(srcdoc, /pixel\(\)/);
    assert.match(srcdoc, /cms-sandbox/);
    assert.doesNotMatch(srcdoc, /allow-same-origin/);
    const frameScript = srcdoc.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    let frameListener: ((event: { source: unknown; data: unknown }) => void) | undefined;
    const frameWindow = {} as {
      cms?: { subscribe: (name: string, handler: (event: { id: string; time: number; context: { campaign: { source: string; campaign: string } } }) => void) => void };
    };
    const frameSandbox = {
      window: frameWindow,
      parent: {},
      crypto,
      Date,
      Math,
      Object,
      console,
      addEventListener: (_type: string, handler: (event: { source: unknown; data: unknown }) => void) => {
        frameListener = handler;
      },
    };
    frameSandbox.parent = frameSandbox;
    frameSandbox.window = frameSandbox as unknown as typeof frameWindow;
    const frameContext = createContext(frameSandbox);
    runInContext(frameScript, frameContext);
    (frameSandbox as { handler?: typeof frameListener }).handler = frameListener;
    const replayed = runInContext(`
      var got;
      window.cms.subscribe("page_view", function (event) { got = event; });
      handler({
        source: parent,
        data: {
          source: "cms-host",
          type: "event",
          name: "page_view",
          id: "11111111-1111-4111-8111-111111111111",
          time: 1700000000000,
          data: {},
          campaign: { source: "newsletter", medium: "email", campaign: "spring" }
        }
      });
      got;
    `, frameContext) as { id?: string; time?: number; context?: { campaign?: { source?: string; campaign?: string } } } | undefined;
    assert.equal(replayed?.id, "11111111-1111-4111-8111-111111111111");
    assert.equal(replayed?.time, 1_700_000_000_000);
    assert.equal(replayed?.context?.campaign?.source, "newsletter");
    assert.equal(replayed?.context?.campaign?.campaign, "spring");
    const view = readFileSync(join(import.meta.dirname, "../../../packages/platform/theme/document-injections.astro"), "utf8");
    assert.match(view, /sandbox="allow-scripts"/);
    assert.doesNotMatch(view, /allow-same-origin/);
  });

  it("gives sandbox events distinct ids when randomUUID is missing and does not forward a dropped one", () => {
    const html = sandboxSnippetSrcdoc("", {
      page: cmsPageContext({ path: "/" }),
      consent: cmsConsentClient(undefined, undefined),
    });
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    const boot = (date: DateConstructor, math: Math) => {
      const posted: { id?: string; data?: { formId?: string } }[] = [];
      const sandbox = {
        window: {} as { cms?: { event: (name: string, data?: Record<string, unknown>) => string; subscribe: (name: string, handler: (event: { id: string; data: { formId?: string } }) => void) => void } },
        parent: { postMessage: (data: { id?: string; data?: { formId?: string } }) => posted.push(data) },
        crypto: {},
        Date: date,
        Math: math,
        Object,
        console,
        addEventListener: () => undefined,
      };
      Object.assign(sandbox, { window: sandbox });
      runInContext(script, createContext(sandbox));
      const cms = sandbox.window.cms;
      assert.ok(cms);
      return { cms, posted };
    };
    const distinct = boot(Date, Math);
    const seen: string[] = [];
    distinct.cms.subscribe("form_submit", (event) => seen.push(`${event.id}:${event.data.formId}`));
    const first = distinct.cms.event("form_submit", { formId: "a" });
    const second = distinct.cms.event("form_submit", { formId: "b" });
    assert.notEqual(first, second);
    assert.match(first, /^[A-Za-z0-9-]{8,80}$/);
    assert.match(second, /^[A-Za-z0-9-]{8,80}$/);
    assert.deepEqual(distinct.posted.map((item) => item.data?.formId), ["a", "b"]);
    assert.deepEqual(seen, [`${first}:a`, `${second}:b`]);
    const collided = boot({ now: () => 1_700_000_000_000 } as DateConstructor, { random: () => 0.5 } as Math);
    const kept: string[] = [];
    collided.cms.subscribe("form_submit", (event) => kept.push(String("formId" in event.data ? event.data.formId : undefined)));
    collided.cms.event("form_submit", { formId: "a" });
    collided.cms.event("form_submit", { formId: "b" });
    assert.deepEqual(kept, ["a"]);
    assert.deepEqual(collided.posted.map((item) => item.data?.formId), ["a"]);
  });

  it("marks sandbox snippets and keeps them behind consent", () => {
    const resolved = resolveDocumentInjections([
      {
        requiredConsent: ["marketing"],
        snippets: [{ placement: "head-end", code: "<script>pixel()</script>", sandbox: true }],
      },
    ], "all.3", 3);
    assert.deepEqual(resolved.snippetsByPlacement["head-end"], [{ code: "<script>pixel()</script>", sandbox: true }]);
    const denied = resolveDocumentInjections([
      { requiredConsent: ["marketing"], snippets: [{ placement: "head-end", code: "pixel()", sandbox: true }] },
    ], undefined, 3);
    assert.deepEqual(denied.snippetsByPlacement["head-end"], []);
  });
});
