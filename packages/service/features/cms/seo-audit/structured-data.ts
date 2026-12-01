import type { DefaultTreeAdapterTypes as Html } from "parse5";
import { attr, elements, textContent } from "./html.ts";
import type { AuditRule } from "./rules.ts";

type Add = (rule: AuditRule, evidence: string) => void;
type Entity = Record<string, unknown>;
const record = (value: unknown): Entity | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Entity : undefined;
const clean = (s: unknown) => typeof s === "string" ? s.trim().replace(/\s+/gu, " ") : "";
function isType(node: Entity, type: string) {
  return [node["@type"]].flat().some(t => typeof t === "string" && t.replace(/^https?:\/\/schema\.org\//, "") === type);
}

function entities(value: unknown, type: string): Entity[] {
  if (Array.isArray(value)) return value.flatMap(node => entities(node, type));
  const node = record(value);
  if (!node) return [];
  return [...(isType(node, type) ? [node] : []), ...entities(node["@graph"], type)];
}

function hasItemListExpression(value: unknown): boolean {
  if (typeof value === "string") return /^\s*\{\{\s*list\.itemList\s*(?:\|[^{}]+)?\}\}\s*$/.test(value);
  if (Array.isArray(value)) return value.some(hasItemListExpression);
  const graph = record(value)?.["@graph"];
  return graph !== undefined && hasItemListExpression(graph);
}

function address(raw: unknown, base: string, preview?: string, absolute = false) {
  if (!clean(raw) || !URL.canParse(clean(raw), absolute ? undefined : base)) return "";
  const u = new URL(clean(raw), absolute ? undefined : base);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return "";
  return u.origin === preview ? new URL(base).origin + u.pathname + u.search + u.hash : u.href;
}

function inspectOrganization(all: Html.Element[], config: unknown, documents: unknown[], base: string, preview: string | undefined, add: Add) {
  const recipes = entities(config, "Organization");
  const actual = entities(documents, "Organization");
  if (!recipes.length) add("Homepage Organization not configured", "Organization");
  if (actual.length !== 1) {
    add("Homepage Organization mismatch", "Organization: expected 1, found " + actual.length);
    return;
  }
  const org = actual[0]!;
  const profiles = [org.sameAs].flat();
  if (!profiles.some(profile => address(record(profile)?.["@id"] ?? profile, base, preview, true)))
    add("Review Organization identity links", "Organization.sameAs has no absolute HTTP(S) profile URL");
  const recipe = recipes[0] ?? {};
  const brand = all.find(el => attr(el, "data-seo-brand") !== undefined);
  const brandName = brand && attr(brand, "data-seo-brand");
  const logo = brand && elements(brand).find(el => el.tagName === "img");
  for (const key of ["name", "@id", "url", "logo"]) {
    const value = (o: Entity) => key === "logo" ? record(o.logo)?.url ?? record(o.logo)?.contentUrl ?? o.logo : o[key];
    const raw = clean(value(org));
    const configured = clean(value(recipe));
    const literal = configured && !configured.includes("{{") ? configured : "";
    const expected = literal || (key === "name" ? brandName : key === "logo" && logo ? attr(logo, "src") : "");
    const normalized = key === "name" ? raw : address(raw, base, preview, true);
    if (!normalized || (expected && normalized !== (key === "name" ? clean(expected) : address(expected, base, preview)))) {
      add("Homepage Organization mismatch", key + ": expected " + (expected || (key === "name" ? "name" : "absolute HTTP(S) URL")) + ", found " + (raw || "—"));
    }
  }
}

const marked = (el: Html.Element, key: string) => attr(el, key) !== undefined;
function enclosing(el: Html.Element, key: string): Html.Element | undefined {
  let n: Html.ParentNode | null = el.parentNode;
  while (n && "tagName" in n) {
    if (marked(n, key)) return n;
    n = n.parentNode;
  }
  return undefined;
}

export function inspectStructuredData(all: Html.Element[], documents: unknown[], config: unknown, home: boolean, base: string, preview: string | undefined, add: Add) {
  if (home) inspectOrganization(all, config, documents, base, preview, add);
  if (config === undefined) return;
  const lists = entities(documents, "ItemList");
  if (!hasItemListExpression(config)) {
    if (lists.length && !entities(config, "ItemList").length) add("Unexpected ItemList", "ItemList is not enabled in the effective recipe");
    return;
  }
  if (!all.some(el => marked(el, "data-seo-list"))) {
    add("ItemList markup unavailable", "Missing data-seo-list container");
    return;
  }
  const cards = all.filter(el => marked(el, "data-seo-item") && enclosing(el, "data-seo-list"));
  if (!cards.length) {
    if (lists.length) add("Unexpected ItemList", "Empty list; found " + lists.length + " ItemList");
    return;
  }
  if (lists.length !== 1) {
    add("ItemList mismatch", "ItemList: expected 1 for " + cards.length + " visible items, found " + lists.length);
    return;
  }
  const rows = lists[0]!.itemListElement;
  if (!Array.isArray(rows)) { add("ItemList mismatch", "Missing itemListElement array"); return; }
  if (rows.length !== cards.length) add("ItemList mismatch", "itemListElement: expected " + cards.length + ", found " + rows.length);
  cards.forEach((card, i) => {
    const parts = [card, ...elements(card).filter(el => enclosing(el, "data-seo-item") === card)];
    const label = parts.find(el => marked(el, "data-seo-name"));
    const link = parts.find(el => el.tagName === "a" && marked(el, "data-seo-link"));
    const name = label && clean(textContent(label));
    const href = link && address(attr(link, "href"), base, preview);
    const row = record(rows[i]);
    const prefix = "item " + (i + 1) + " ";
    if (!name || !href) add("ItemList markup unavailable", prefix + "missing visible " + (!name ? "name" : "detail link"));
    if (!row || !isType(row, "ListItem")) { add("ItemList mismatch", prefix + "expected ListItem for " + (name || href || "—")); return; }
    const diff = (key: string, want: string | number, got: unknown) => {
      if (want !== got) add("ItemList mismatch", prefix + key + ": expected " + want + ", found " + (got ?? "—"));
    };
    diff("position", i + 1, row.position);
    if (name) diff("name", name, clean(row.name));
    if (href && href !== address(row.url, base, preview, true)) diff("url", href, row.url);
  });
}
