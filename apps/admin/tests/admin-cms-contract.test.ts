import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const adminContract = "apps/admin/src/features/cms/contract";
const platformContract = "packages/service/features/cms/contract";

describe("admin cms contract copies", () => {
  for (const name of readdirSync(platformContract)) {
    if (!name.endsWith(".ts")) continue;
    it(`matches platform ${name}`, () => {
      assert.equal(readFileSync(`${adminContract}/${name}`, "utf8"), readFileSync(`${platformContract}/${name}`, "utf8"));
    });
  }

  it("matches the theme manifest with admin-local imports", () => {
    const platform = readFileSync("packages/platform/theme/manifest.ts", "utf8").replaceAll('from "@service/features/cms/contract/', 'from "./');
    assert.equal(readFileSync(`${adminContract}/manifest.ts`, "utf8"), platform);
  });

  it("matches setting content with admin-local imports", () => {
    const platform = readFileSync("packages/platform/theme/setting-content.ts", "utf8").replaceAll('from "@service/features/cms/contract/', 'from "./');
    assert.equal(readFileSync(`${adminContract}/setting-content.ts`, "utf8"), platform);
  });

  it("matches the theme point contract", () => {
    assert.equal(
      readFileSync(`${adminContract}/point.ts`, "utf8"),
      readFileSync("packages/platform/theme/point.ts", "utf8"),
    );
  });

  it("matches viewport strategies", () => {
    assert.equal(readFileSync(`${adminContract}/viewport.ts`, "utf8"), readFileSync("packages/platform/theme/viewport.ts", "utf8"));
  });

  it("matches the chat message card", () => {
    assert.equal(
      readFileSync("apps/admin/src/features/chat/components/message-card.tsx", "utf8"),
      readFileSync("packages/platform/theme/chat/message-card.tsx", "utf8"),
    );
  });
});

describe("admin translation work states", () => {
  it("matches the service declaration", () => {
    const declaration = /export const translationWorkStates = \[[^\]]+\] as const;\nexport type TranslationWorkState = \(typeof translationWorkStates\)\[number\];/;
    const service = readFileSync("packages/service/common/translation/state.ts", "utf8").match(declaration);
    const admin = readFileSync("apps/admin/src/api/modules/translation.ts", "utf8").match(declaration);
    assert.ok(service);
    assert.equal(admin?.[0], service[0]);
  });
});
