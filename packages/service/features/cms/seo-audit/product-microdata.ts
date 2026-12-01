import type { DefaultTreeAdapterTypes as Html } from "parse5";
import { attr, textContent } from "./html.ts";
import { checksSchemaType } from "./rules.ts";

type Item = Record<string, unknown>;

const schema = /^https?:\/\/schema\.org\//;
const dates = new Set(["datePublished", "dateModified", "uploadDate"]);
const urlAttributes = new Map([
  ["audio", "src"], ["embed", "src"], ["iframe", "src"], ["img", "src"], ["source", "src"], ["track", "src"], ["video", "src"],
  ["a", "href"], ["area", "href"], ["link", "href"], ["object", "data"],
]);

function tokens(value: string | undefined) {
  return (value ?? "").split(/[\t\n\f\r ]+/).filter(Boolean);
}

function url(value: string | undefined, base: string) {
  return value !== undefined && URL.canParse(value, base) ? new URL(value, base).href : "";
}

function propertyValue(element: Html.Element, base: string) {
  const urlAttribute = urlAttributes.get(element.tagName);
  if (urlAttribute) {
    const href = url(attr(element, urlAttribute), base);
    return href ? { "@id": href } : "";
  }
  if (element.tagName === "meta") return attr(element, "content") ?? "";
  if (element.tagName === "data" || element.tagName === "meter") return attr(element, "value") ?? "";
  if (element.tagName === "time") return attr(element, "datetime") ?? textContent(element);
  return textContent(element);
}

function properties(root: Html.Element, byId: Map<string, Html.Element>, positions: Map<Html.Element, number>) {
  const seen = new Set([root]);
  const found: Html.Element[] = [];
  const pending = root.childNodes.filter((child): child is Html.Element => "tagName" in child);
  for (const id of tokens(attr(root, "itemref"))) {
    const target = byId.get(id);
    if (target) pending.push(target);
  }
  while (pending.length) {
    const element = pending.pop()!;
    if (seen.has(element)) continue;
    seen.add(element);
    if (attr(element, "itemprop") !== undefined) found.push(element);
    if (attr(element, "itemscope") !== undefined) continue;
    for (const child of element.childNodes) if ("tagName" in child) pending.push(child);
  }
  return found.sort((a, b) => positions.get(a)! - positions.get(b)!);
}

export function productMicrodata(all: Html.Element[], base: string) {
  const scopes = all.filter(element => attr(element, "itemscope") !== undefined);
  if (!scopes.some(element => tokens(attr(element, "itemtype")).some(type => schema.test(type) && checksSchemaType(type)))) return;
  const byId = new Map<string, Html.Element>();
  const positions = new Map<Html.Element, number>();
  for (const [position, element] of all.entries()) {
    positions.set(element, position);
    const id = attr(element, "id");
    if (id && !byId.has(id)) byId.set(id, element);
  }
  const scopesByElement = new Map(scopes.map((element, index) => {
    const types = tokens(attr(element, "itemtype")).filter(type => URL.canParse(type));
    const itemId = types.length ? url(attr(element, "itemid")?.trim() || undefined, base) : "";
    return [element, { id: itemId || "_:microdata-" + index, types, properties: properties(element, byId, positions) }] as const;
  }));
  const schemaScopes = new Set([...scopesByElement.values()].filter(scope => schema.test(scope.types[0] ?? "")));
  for (const scope of schemaScopes) {
    for (const property of scope.properties) {
      const child = scopesByElement.get(property);
      if (child && !child.types.length && tokens(attr(property, "itemprop")).length) schemaScopes.add(child);
    }
  }
  const types = new Set<string>();
  const roots: Item[] = [];
  const items: Item[] = [];
  for (const [element, scope] of scopesByElement) {
    const { id, types: itemTypes } = scope;
    itemTypes.filter(type => schema.test(type)).forEach(type => types.add(type.replace(schema, "")));
    const item: Item = Object.assign(Object.create(null), { "@id": id, "@type": itemTypes });
    for (const property of scope.properties) {
      const nested = scopesByElement.get(property);
      const value = nested ? { "@id": nested.id } : propertyValue(property, base);
      for (const token of new Set(tokens(attr(property, "itemprop")))) {
        if (!schema.test(token) && !schemaScopes.has(scope)) continue;
        const name = token.replace(schema, "");
        if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(name)) continue;
        const content = !nested && property.tagName === "span" && dates.has(name) ? attr(property, "content") : undefined;
        const values = item[name];
        if (Array.isArray(values)) values.push(content ?? value);
        else item[name] = [content ?? value];
      }
    }
    items.push(item);
    if (attr(element, "itemprop") === undefined) roots.push({ "@id": id });
  }
  return { document: { "@graph": roots, items }, types };
}
