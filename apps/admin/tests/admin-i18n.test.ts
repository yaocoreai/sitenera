import assert from "node:assert/strict";
import { test } from "node:test";

import { textHash } from "../scripts/i18n/hash.ts";
import { applyStoredLocale, getLocale, setLocale, type Locale } from "../src/common/i18n/locale.ts";
import { installManifest } from "../src/common/i18n/manifest.ts";
import { applyScenes, setActiveLocale } from "../src/common/i18n/store.ts";
import { msg, t } from "../src/common/i18n/text.ts";

const scene = "admin-ui.test";
const greeting = "Hello {name}";
const remark = "Set the remark to {text}";

installManifest({
  [scene]: {
    context: "test",
    texts: { [textHash(greeting)]: greeting, [textHash(remark)]: remark },
  },
});

function withLocale(locale: Locale, run: () => void) {
  const previousDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { lang: "en" } } });
  try {
    setLocale(locale);
    run();
  } finally {
    setActiveLocale(undefined);
    setLocale("en");
    Object.defineProperty(globalThis, "document", { configurable: true, value: previousDocument });
  }
}

test("english uses the source text and fills variables", () => {
  assert.equal(t(greeting, { name: "Ada" }), "Hello Ada");
  assert.equal(t("Plain text"), "Plain text");
  assert.equal(msg("Marked only"), "Marked only");
});

test("a non-english locale shows the source until its translation arrives", () => {
  withLocale("zh", () => {
    setActiveLocale("zh");
    assert.equal(t(greeting, { name: "Ada" }), "Hello Ada");
    applyScenes("zh", { [scene]: { stamp: "greeting", texts: { [textHash(greeting)]: "\u4f60\u597d {name}" } } });
    assert.equal(t(greeting, { name: "Ada" }), "\u4f60\u597d Ada");
    assert.equal(t("Unlisted text"), "Unlisted text");
  });
});

test("translations stay hidden while the locale is not active", () => {
  withLocale("zh", () => {
    applyScenes("zh", { [scene]: { stamp: "greeting", texts: { [textHash(greeting)]: "\u4f60\u597d {name}" } } });
    assert.equal(t(greeting, { name: "Ada" }), "Hello Ada");
  });
});

test("t keeps dollar signs that were filled into a translation", () => {
  withLocale("zh", () => {
    setActiveLocale("zh");
    applyScenes("zh", { [scene]: { stamp: "remark", texts: { [textHash(remark)]: "\u5c06\u5907\u6ce8\u8bbe\u4e3a {text}" } } });
    assert.equal(t(remark, { text: "$&" }), "\u5c06\u5907\u6ce8\u8bbe\u4e3a $&");
    assert.equal(t(remark, { text: "$$" }), "\u5c06\u5907\u6ce8\u8bbe\u4e3a $$");
    assert.equal(t(`  ${remark}  `, { text: "$'" }), "  \u5c06\u5907\u6ce8\u8bbe\u4e3a $'  ");
  });
});

test("Admin starts in English and honors an explicitly saved language", () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let stored: string | null = null;
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: {} } });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => stored, setItem: (_key: string, value: string) => { stored = value; } },
  });
  try {
    applyStoredLocale();
    assert.equal(getLocale(), "en");
    setLocale("fr");
    applyStoredLocale();
    assert.equal(getLocale(), "fr");
    assert.equal(document.documentElement.lang, "fr");
    stored = null;
    applyStoredLocale();
  } finally {
    if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (savedStorage) Object.defineProperty(globalThis, "localStorage", savedStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a newly supported locale can use a loaded translation", () => {
  withLocale("fr", () => {
    assert.equal(document.documentElement.lang, "fr");
    setActiveLocale("fr");
    applyScenes("fr", { [scene]: { stamp: "greeting", texts: { [textHash(greeting)]: "Bonjour {name}" } } });
    assert.equal(t(greeting, { name: "Ada" }), "Bonjour Ada");
  });
});

test("scoped messages show partial updates and ignore another scene's translation", () => {
  const archive = "admin-ui.archive";
  const inbox = "admin-ui.inbox";
  const open = textHash("Open");
  const close = textHash("Close");
  const texts = { [open]: "Open", [close]: "Close" };
  installManifest({
    [archive]: { context: "files", texts },
    [inbox]: { context: "messages", texts },
  });
  withLocale("zh", () => {
    setActiveLocale("zh");
    applyScenes("zh", { [archive]: { stamp: "1", texts: { [open]: "\u5f00\u542f" } } });
    assert.equal(t("Open", undefined, archive), "\u5f00\u542f");
    assert.equal(t("Close", undefined, archive), "Close");
    assert.equal(t("Open", undefined, inbox), "Open");
    applyScenes("zh", { [inbox]: { stamp: "1", texts: { [open]: "\u6253\u5f00" } } });
    assert.equal(t("Open", undefined, inbox), "\u6253\u5f00");
    applyScenes("zh", { [archive]: { stamp: "2", texts: { [open]: "\u5f00\u542f", [close]: "\u5173\u95ed" } } });
    assert.equal(t("Close", undefined, archive), "\u5173\u95ed");
    applyScenes("zh", { [archive]: null });
    assert.equal(t("Close", undefined, archive), "Close");
    assert.equal(t("Open", undefined, inbox), "\u6253\u5f00");
  });
});

test("an unauthenticated screen displays English and a deleted translation falls back to English", () => {
  const source = "Checking installation status...";
  const id = textHash(source);
  const key = "admin-ui.app.installation.status-screen";
  installManifest({ [key]: { context: "installation", texts: { [id]: source } } });
  withLocale("zh", () => {
    assert.equal(t(source, undefined, key), source);
    applyScenes("zh", { [key]: { stamp: "1", texts: { [id]: "\u6b63\u5728\u68c0\u67e5\u5b89\u88c5…" } } });
    assert.equal(t(source, undefined, key), source);
    setActiveLocale("zh");
    assert.equal(t(source, undefined, key), "\u6b63\u5728\u68c0\u67e5\u5b89\u88c5…");
    applyScenes("zh", { [key]: null });
    assert.equal(t(source, undefined, key), source);
  });
});
