import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsManifestService } from "@service/features/cms/manifest/service.ts";
import { createCmsConsentService } from "@service/features/cms/consent/service.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import { createCmsRedirectService } from "@service/features/cms/redirect/service.ts";
import { createCmsInjectionService } from "@service/features/cms/injection/service.ts";
import { createCmsThemeService } from "@service/features/cms/theme/service.ts";
import { cmsConfigFrom, cmsInjectionConfigKey } from "@service/features/cms/site/document.ts";
import { commentTypePolicyKey } from "@service/features/comment/settings.ts";
import { siteConfiguration } from "@service/features/cms/seo-audit/configuration.ts";

test("site setup checks work before a crawl, ignore disabled options and pick up configuration repairs", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables]));
  const status = async () => Object.fromEntries((await siteConfiguration(db)).map(row => [row.key, row.status]));
  const initial = await status();
  assert.equal(initial.domains, "issue");
  assert.equal(initial.theme, "issue");
  assert.equal(initial.merchant, "off");
  assert.equal(initial.consent, "off");
  assert.equal(initial.manifest, "off");
  assert.equal(initial.comments, "off");
  const config = cmsConfigFrom(db);
  const policyKey = commentTypePolicyKey("cms.site");
  await config.set(policyKey, { value: { enabled: true }, visibility: "private" });
  assert.equal((await status()).comments, "healthy");
  await config.set(policyKey, { value: { enabled: "invalid" }, visibility: "private" });
  assert.equal((await status()).comments, "issue");
  await config.delete(policyKey);
  const site = await createCmsSiteService(db).create({defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    domains: [{host: "example.com", canonicalPolicy: "independent"}]});
  const manifest = createCmsManifestService(db);
  const saved = await manifest.create(undefined, {manifestJson: {}, status: "active"});
  const consent = createCmsConsentService(db);
  await consent.update(undefined, {expectedRevision: (await consent.read())?.revision ?? undefined, consent: {
    consentPolicy: {reference: "module.legal", id: "missing"}, version: 1, maxAgeDays: 30,
  }});
  const active = await status();
  assert.equal(active.site, "healthy");
  assert.equal(active.domains, "healthy");
  assert.equal(active.languages, "healthy");
  assert.equal(active.home, "issue");
  assert.equal(active.manifest, "issue");
  assert.equal(active.consent, "issue");
  await manifest.update(saved.id, {expectedRevision: saved.revision, manifestJson: {short_name: "Example"}});
  assert.equal((await status()).manifest, "healthy");
  assert.equal(active.redirects, "off");
  const redirects = createCmsRedirectService(db);
  await redirects.create(site.id, {fromPath: "/first", toPath: "/second#top"});
  assert.equal((await status()).redirects, "healthy");
  const back = await redirects.create(site.id, {host: "example.com", fromPath: "/second", toPath: "/first"});
  assert.equal((await status()).redirects, "issue");
  await redirects.update(back.id, {expectedRevision: back.revision, toPath: "/last"});
  assert.equal((await status()).redirects, "healthy");
  const injections = createCmsInjectionService(db);
  assert.equal((await status()).injections, "off");
  const script = await injections.create(site.id, {snippets: [{placement: "head-end", code: "<script></script>"}], requiredConsent: []});
  assert.equal((await status()).injections, "healthy");
  await cmsConfigFrom(db).delete(cmsInjectionConfigKey(script.id));
  assert.equal((await status()).injections, "issue");
  assert.equal(active.indexnow, "off");
  const domains = createCmsDomainService(db);
  const [domain] = (await domains.list(site.id, { offset: 0, limit: 1 })).items;
  const file = await createCmsSiteFileService(db).create(site.id, {
    path: "/abcdefgh.txt", content: { type: "text", text: "abcdefgh" }, contentType: "text/plain",
  });
  await domains.update(domain!.id, { expectedRevision: domain!.revision, indexNowFileId: file.id });
  assert.equal((await status()).indexnow, "healthy");
  await db.prepare("update cms_files set content_json='{}' where id=?").bind(file.id).run();
  assert.equal((await status()).indexnow, "issue");
  const module = await createCmsModuleService(db).create(site.id, { key: "legal", name: "Legal", type: "page", routePrefix: "" });
  await installEntityFixture(db, module.id, { key: module.key });
  const entry = await createCmsEntryService(db).create(module.id, { page: { routeKey: "/policy", templateKey: "page" } });
  await consent.update(site.id, { expectedRevision: (await consent.read())!.revision!, consent: {
    consentPolicy: { reference: "module.legal", id: entry.id }, version: 1, maxAgeDays: 30,
  }});
  const themes = createCmsThemeService(db);
  const theme = await themes.createInitial(site.id, "Test");
  assert.equal((await status()).templates, "issue");
  await themes.ensureInstance({themeId: theme.id, instanceKey: "page", name: "Page"});
  assert.equal((await status()).templates, "healthy");
  assert.equal((await status()).consent, "healthy");
  await db.prepare("update cms_pages set status='inactive' where id=?").bind(entry.page!.id).run();
  assert.equal((await status()).consent, "issue");
});
