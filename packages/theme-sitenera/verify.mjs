import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "parse5";
import { SaxesParser } from "saxes";
import { copy, guideSections, locales, paths, slugs, url } from "./snippets/content.ts";

const directory = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, "../../deploy/theme-mocks/theme-sitenera");
const previewOrigin = "https://preview.invalid";

function readPage(locale, path) {
  const route = url(locale, path);
  const document = parse(readFileSync(resolve(directory, route.slice(1), "index.html"), "utf8"));
  const nodes = [];

  function visit(node) {
    if (node.tagName) nodes.push(node);
    for (const child of node.childNodes ?? []) visit(child);
  }

  visit(document);
  return { locale, path, route, nodes };
}

const attr = (node, name) => node?.attrs?.find((entry) => entry.name === name)?.value;
const pages = new Map(locales.flatMap((locale) => paths.map((path) => {
  const page = readPage(locale, path);
  return [page.route, page];
})));

for (const locale of locales) {
  const docsRoute = url(locale, "docs");
  const searchIndexUrl = docsRoute + "search-index.json";
  const search = pages.get(docsRoute).nodes.find((node) => attr(node, "data-guide-search") !== undefined);
  assert.equal(attr(search, "data-index"), searchIndexUrl, `Search index URL on ${docsRoute}`);
  const index = JSON.parse(readFileSync(resolve(directory, "." + searchIndexUrl), "utf8"));
  assert.deepEqual(Object.keys(index).sort(), [...slugs].sort(), `Search index entries on ${docsRoute}`);
  assert.ok(Object.values(index).every((text) => typeof text === "string" && text.trim()), `Search body text on ${docsRoute}`);
}

const root = pages.get("/");
const canonical = attr(root.nodes.find((node) => attr(node, "rel") === "canonical"), "href");
const origin = canonical ? new URL(canonical).origin : previewOrigin;
const robots = readFileSync(resolve(directory, "robots.txt"), "utf8");
assert.equal(robots, canonical
  ? `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`
  : "User-agent: *\nDisallow: /\n");
const icon = attr(root.nodes.find((node) => attr(node, "rel") === "icon"), "href");
assert.ok(icon, "The homepage needs the project SVG favicon.");
const iconPath = new URL(icon, origin).pathname;
assert.deepEqual(
  readFileSync(resolve(directory, "." + iconPath)),
  readFileSync(resolve(import.meta.dirname, "../../apps/admin/src/assets/sitenera.svg")),
  "The public favicon must use the existing project SVG.",
);
let references = 0;
let diagrams = 0;
const chapterOrders = guideSections.map(({ groups }) => groups.flatMap(({ guides }) => guides.map((slug) => "docs/" + slug)));

for (const page of pages.values()) {
  assert.equal(attr(page.nodes.find((node) => node.tagName === "html"), "lang"), copy[page.locale].lang, page.route);
  assert.equal(page.nodes.filter((node) => node.tagName === "h1").length, 1, page.route);
  const robotsMeta = page.nodes.find((node) => attr(node, "name") === "robots");
  assert.equal(attr(robotsMeta, "content"), canonical ? undefined : "noindex", page.route);

  const guidePath = page.path.startsWith("docs/")
    ? resolve(import.meta.dirname, "docs", page.locale, page.path.slice("docs/".length) + ".md")
    : undefined;
  const expectedDiagrams = guidePath
    ? (readFileSync(guidePath, "utf8").match(/^ {0,3}(?:`{3,}|~{3,})[ \t]*mermaid(?:[ \t]|$)/gm) ?? []).length
    : 0;
  const diagramSources = page.nodes.filter((node) =>
    node.tagName === "pre" && attr(node, "data-language") === "mermaid",
  );
  assert.equal(diagramSources.length, expectedDiagrams, `Mermaid sources on ${page.route}`);
  for (const source of diagramSources) {
    const code = source.childNodes.find((node) => node.tagName === "code");
    assert.ok(code?.childNodes.length, `Missing readable Mermaid source on ${page.route}`);
  }
  const diagramScripts = page.nodes.filter((node) =>
    node.tagName === "script" && attr(node, "src")?.includes("/MarkdownDiagrams."),
  );
  assert.equal(diagramScripts.length, Number(expectedDiagrams > 0), `Mermaid loader on ${page.route}`);
  diagrams += diagramSources.length;

  const chapterOrder = chapterOrders.find((order) => order.includes(page.path)) ?? [];
  const position = chapterOrder.indexOf(page.path);
  const expectedChapterLinks = [
    ["prev", chapterOrder[position - 1]],
    ["next", position < 0 ? undefined : chapterOrder[position + 1]],
  ].filter(([, target]) => target).map(([direction, target]) => [direction, url(page.locale, target)]);
  const chapterLinks = page.nodes.filter((node) =>
    node.tagName === "a" && ["prev", "next"].includes(attr(node, "rel")),
  ).map((node) => [attr(node, "rel"), attr(node, "href")]);
  assert.deepEqual(chapterLinks, expectedChapterLinks, `Chapter navigation on ${page.route}`);

  for (const node of page.nodes) {
    const direct = [attr(node, "href"), attr(node, "src")].filter(Boolean);
    const candidates = attr(node, "srcset")?.split(",").map((entry) => entry.trim().split(/\s/)[0]) ?? [];

    for (const value of [...direct, ...candidates]) {
      const target = new URL(value, origin + page.route);
      if (target.origin !== origin) continue;

      const pathname = decodeURIComponent(target.pathname);
      const publicPath = pathname.endsWith("/") ? pathname : pathname + "/";
      const linkedPage = pages.get(publicPath);
      const asset = resolve(directory, "." + pathname);
      assert.ok(linkedPage || statSync(asset, { throwIfNoEntry: false })?.isFile(), `${page.route} → ${value}`);

      if (target.hash && linkedPage) {
        const id = decodeURIComponent(target.hash.slice(1));
        assert.ok(linkedPage.nodes.some((node) => attr(node, "id") === id), `${page.route} → ${value}`);
      }
      references++;
    }
  }

  const pageCanonical = attr(page.nodes.find((node) => attr(node, "rel") === "canonical"), "href");
  assert.equal(pageCanonical, canonical ? origin + page.route : undefined, page.route);
  const alternates = new Map(page.nodes.filter((node) =>
    node.tagName === "link" && attr(node, "rel") === "alternate" && attr(node, "hreflang"),
  ).map((node) => [attr(node, "hreflang"), attr(node, "href")]));
  assert.deepEqual(alternates, canonical ? expectedAlternates(page) : new Map(), page.route);
}

function expectedAlternates(page) {
  return new Map([
    ...locales.map((locale) => [copy[locale].lang, origin + url(locale, page.path)]),
    ["x-default", origin + url("zh", page.path)],
  ]);
}

const sitemap = resolve(directory, "sitemap.xml");
assert.equal(existsSync(sitemap), Boolean(canonical), "Sitemap and canonical metadata must be enabled together.");
if (canonical) {
  const entries = new Map();
  const parser = new SaxesParser({ xmlns: true });
  let entry;
  let readingLocation = false;

  parser.on("opentag", (tag) => {
    if (tag.name === "url") {
      entry = { location: "", alternates: new Map() };
    } else if (tag.name === "loc") {
      readingLocation = true;
    } else if (tag.name === "xhtml:link") {
      assert.equal(tag.attributes.rel?.value, "alternate");
      entry.alternates.set(tag.attributes.hreflang?.value, tag.attributes.href?.value);
    }
  });

  parser.on("text", (value) => {
    if (readingLocation) entry.location += value;
  });

  parser.on("closetag", ({ name }) => {
    if (name === "loc") readingLocation = false;
    if (name === "url") {
      assert.ok(!entries.has(entry.location), `Duplicate sitemap URL: ${entry.location}`);
      entries.set(entry.location, entry.alternates);
    }
  });

  parser.write(readFileSync(sitemap, "utf8")).close();
  assert.equal(entries.size, pages.size, "Sitemap page count");
  for (const page of pages.values()) {
    assert.deepEqual(entries.get(origin + page.route), expectedAlternates(page), page.route);
  }
}

console.log(`Verified ${pages.size} pages, ${references} internal references, and ${diagrams} diagram fallbacks${canonical ? ", including sitemap and language alternates" : ""}.`);
