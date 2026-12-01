import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeCmsRouteKey,
  normalizeRoutePrefix,
  pageRouteFieldDescription,
  pageRouteKeyError,
  pageRoutePrefix,
  publishedThemeEditorPath,
} from "../src/features/cms/modules/lib/site-module.ts";

describe("published theme editor path", () => {
  it("opens the published theme on a module, and on an entry id when one is given", () => {
    assert.equal(publishedThemeEditorPath("theme-1", "blog"), "/cms/themes/theme-1/edit?moduleKey=blog");
    assert.equal(
      publishedThemeEditorPath("theme-1", "blog", "entry-1"),
      "/cms/themes/theme-1/edit?moduleKey=blog&pageId=entry-1",
    );
    assert.equal(publishedThemeEditorPath("a/b", "page", "home-entry"), "/cms/themes/a%2Fb/edit?moduleKey=page&pageId=home-entry");
    assert.equal(publishedThemeEditorPath("theme-1", "page", ""), "/cms/themes/theme-1/edit?moduleKey=page");
  });
});

describe("cms route paths", () => {
  it("accepts an empty module prefix or a path longer than 3 characters", () => {
    assert.equal(normalizeRoutePrefix(""), "");
    assert.equal(normalizeRoutePrefix("/"), "");
    assert.equal(normalizeRoutePrefix("///"), "");
    assert.equal(normalizeRoutePrefix("/sss"), "/sss");
    assert.equal(normalizeRoutePrefix("sss"), "/sss");
    assert.equal(normalizeRoutePrefix("NOTES"), "/notes");
    assert.equal(normalizeRoutePrefix("/blog/posts"), "/blog/posts");
  });

  it("rejects module prefixes that collide with a language code", () => {
    for (const prefix of ["/ss", "ss", "/s", "/en", "/ss-ss", "/en-us", "/EN-US", "/zh-cn", "ab", "/a/bc", "//ss"]) {
      assert.throws(() => normalizeRoutePrefix(prefix), /language codes/i, prefix);
    }
    assert.throws(() => normalizeRoutePrefix("/hello_world"), /Invalid routePrefix/);
    assert.throws(() => normalizeRoutePrefix("/hello?x=1"), /Invalid routePrefix/);
  });

  it("requires an entry path to be a rooted url of english letters, numbers, slashes, hyphens, and underscores", () => {
    assert.equal(pageRouteKeyError("", ""), undefined);
    assert.equal(pageRouteKeyError("/", ""), undefined);
    assert.equal(pageRouteKeyError("/hello", ""), undefined);
    assert.equal(pageRouteKeyError("/Hello_World", ""), undefined);
    assert.equal(normalizeCmsRouteKey("/Hello_World"), "/hello_world");
    assert.equal(pageRouteKeyError("/hello-world", "/blog"), undefined);
    assert.equal(pageRouteKeyError("/news/ss", ""), undefined);
    assert.equal(pageRouteKeyError("/ss", "/blog"), undefined);
    assert.equal(pageRouteKeyError("/en-us", "/news"), undefined);
    assert.equal(pageRouteKeyError("hello", ""), "Path must start with /");
    assert.match(pageRouteKeyError("/hello world", "") ?? "", /English letters/);
    assert.match(pageRouteKeyError("/hello_", "") ?? "", /start and end with a letter or number/);
    assert.match(pageRouteKeyError("/ss", "") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/SS", "") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/ss-ss", "") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/en-us/about", "") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/go", "") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/", "/ss") ?? "", /public path is reserved/);
    assert.match(pageRouteKeyError("/ss", "/") ?? "", /empty module prefix/);
    assert.match(pageRouteKeyError("/ss", "///") ?? "", /empty module prefix/);
    assert.equal(pageRouteKeyError("/sss", ""), undefined);
    assert.equal(pageRouteKeyError("/hello", "///"), undefined);
    assert.match(pageRouteKeyError(`/${"a".repeat(255)}`, "") ?? "", /255 characters/);
  });

  it("normalizes module prefixes", () => {
    assert.equal(pageRoutePrefix("NOTES"), "/notes");
    assert.equal(pageRoutePrefix("/sss/"), "/sss");
    assert.equal(pageRoutePrefix("///"), "");
    assert.throws(() => pageRoutePrefix("/ss"), /language codes/i);
  });

  it("does not present an invalid entry path as its public path", () => {
    assert.equal(pageRouteFieldDescription("", "", "entry-id").includes("/entry-id"), true);
    assert.equal(pageRouteFieldDescription("", "hello").startsWith("Public path"), false);
    assert.equal(pageRouteFieldDescription("", "/SS").includes("Public path /ss"), false);
    assert.equal(pageRouteFieldDescription("", "/Hello").startsWith("Public path /hello"), true);
    assert.equal(pageRouteFieldDescription("/blog", "/ss").startsWith("Public path /blog/ss"), true);
  });
});
