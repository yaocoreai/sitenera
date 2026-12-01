import assert from "node:assert/strict";
import test from "node:test";
import { expandDomainTemplate, parseDomainTemplate, reverseDomainTemplate } from "../../../packages/service/features/cms/domain-template.ts";

test("alias templates preserve raw queries only when forwarding paths", () => {
  const template = "https://www.example/JA-JP${path}";
  assert.equal(expandDomainTemplate(template, "/"), "https://www.example/ja-jp");
  assert.equal(expandDomainTemplate(template, "/Products//Item/", "?x=A+B&%74icket=one&x=a%20b&ticket=two"), "https://www.example/ja-jp/products/item?x=A+B&x=a%20b");
  assert.equal(expandDomainTemplate("https://www.example/SALE", "/page", "?id=1"), "https://www.example/sale");
  const saved = "https://www.example/Plants#Cultivars";
  assert.equal(expandDomainTemplate(saved, "/other", "?q=1"), "https://www.example/plants#Cultivars");
  assert.throws(() => parseDomainTemplate(saved));
  for (const root of ["https://www.example/${path}", "https://www.example${path}"]) {
    assert.equal(expandDomainTemplate(root, "/Products/"), "https://www.example/products");
    assert.equal(reverseDomainTemplate(root, "/Products/"), "/products");
  }
  assert.equal(reverseDomainTemplate(template, "/JA-jp/"), "/");
  assert.equal(reverseDomainTemplate(template, "/ja-jp//PRODUCTS"), "/products");
  assert.equal(reverseDomainTemplate(template, "/ja-jp-extra"), undefined);
  assert.equal(reverseDomainTemplate("https://www.example/ja-jp", "/ja-jp"), "/ja-jp");
  assert.equal(reverseDomainTemplate("https://www.example/ja-jp", "/ja-jp/list"), undefined);
  assert.throws(() => expandDomainTemplate(template, "/" + "x".repeat(2048)));
});

test("only the exact trailing path marker is accepted", () => {
  for (const value of ["ftp://example.org", "https://a:443", "http://a:80/", "https://u@a/", "https://a?", "https://a/#", "https://${path}.example", "https://a/${path}/x", "https://a/${path}${path}", "https://a/\\b", "https://a/p?x=${path}"]) {
    assert.throws(() => parseDomainTemplate(value), Error, value);
  }
});

test("rejects templates whose encoded root destination already exceeds the limit", () => {
  const base = "https://example.org/";
  const exact = base + "a".repeat(2048 - base.length);
  assert.equal(expandDomainTemplate(exact, "/").length, 2048);
  assert.throws(() => parseDomainTemplate(exact + "a"));
  assert.throws(() => parseDomainTemplate(base + "\u65c5".repeat(226) + "${path}"));
});
