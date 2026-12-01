import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { appCapabilities } from "@service/app/capabilities.ts";
import { appBackgroundModules, appQueues } from "@service/app/background-modules.ts";
import { appCms } from "@service/app/cms.ts";
import { registeredAppCapabilities, registerAppCapabilities, resetAppCapabilities } from "@service/common/app/registry.ts";
import { registerBackgroundCatalog, registeredBackgroundCatalog, resetBackgroundCatalog } from "@service/common/queue/registration.ts";
import { hasCmsInstalledValue } from "@service/features/cms/type-registry.ts";
import { defineCms, resetCmsAssembly } from "@service/features/cms/type-catalog.ts";
import { cmsInstalledValueNames, cmsTypeCatalog } from "@service/features/cms/type-registry.ts";

describe("composition root reload", () => {
  it("clears the cached registry before the composition root registers again", () => {
    const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.match(source("../../../packages/service/app/cms.ts"), /resetCmsAssembly\(\);\nexport const appCms = defineCms\(/);
    assert.match(source("../../../packages/service/app/background-modules.ts"), /resetBackgroundCatalog\(\);\nregisterBackgroundCatalog\(/);
    assert.match(source("../../../packages/service/app/capabilities.ts"), /resetAppCapabilities\(\);\nregisterAppCapabilities\(/);
  });

  it("rejects a second CMS assembly until the previous one is cleared", () => {
    const names = cmsInstalledValueNames();
    assert.ok(names.includes("text"));
    assert.throws(() => defineCms({ registrations: appCms.registrations }), /CMS types are already installed/);
    resetCmsAssembly();
    assert.throws(() => cmsTypeCatalog(), /CMS types are not installed/);
    assert.equal(hasCmsInstalledValue("text"), false);
    const rebuilt = defineCms({ registrations: appCms.registrations });
    assert.deepEqual(cmsInstalledValueNames(), names);
    assert.deepEqual(rebuilt.types.types, appCms.types.types);
    assert.equal(hasCmsInstalledValue("text"), true);
    assert.equal(hasCmsInstalledValue("removed-type"), false);
  });

  it("rejects a second background catalog until the previous one is cleared", () => {
    const modules = registeredBackgroundCatalog().modules;
    assert.equal(modules.length, appBackgroundModules.length);
    assert.throws(
      () => registerBackgroundCatalog({ queues: appQueues, modules: appBackgroundModules }),
      /Background catalog is already registered/,
    );
    resetBackgroundCatalog();
    assert.throws(() => registeredBackgroundCatalog(), /Background catalog is not registered/);
    registerBackgroundCatalog({ queues: appQueues, modules: appBackgroundModules });
    assert.equal(registeredBackgroundCatalog().modules.length, appBackgroundModules.length);
  });

  it("rejects a second capability list until the previous one is cleared", () => {
    assert.equal(registeredAppCapabilities(), appCapabilities);
    assert.throws(() => registerAppCapabilities(appCapabilities), /App capabilities are already registered/);
    resetAppCapabilities();
    assert.throws(() => registeredAppCapabilities(), /App capabilities are not registered/);
    registerAppCapabilities(appCapabilities);
    assert.equal(registeredAppCapabilities(), appCapabilities);
  });
});
