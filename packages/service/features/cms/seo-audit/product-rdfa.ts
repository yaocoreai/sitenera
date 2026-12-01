import type { Transform } from "node:stream";
import { RdfaParser } from "rdfa-streaming-parser";
import type { DefaultTreeAdapterTypes as Html } from "parse5";
import { checksSchemaType } from "./rules.ts";

type Term = { termType: string; value: string; equals(other: Term): boolean };
type Triple = { subject: Term; predicate: Term; object: Term };
type Item = Record<string, unknown>;
type ListCell = { first?: Term; rest?: Term; ambiguous?: true };

const schema = /^https?:\/\/schema\.org\//;
const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const nestedProperties = new Set([
  "about", "mainEntity", "hasVariant", "mentions", "item", "itemListElement", "itemReviewed", "isRelatedTo", "isSimilarTo",
]);
const pageTypes = new Set(["WebPage", "ItemPage", "CollectionPage"]);
const rdfaDeclarations = new Set(["typeof", "vocab", "prefix"]);
const rdfaRelations = new Set(["property", "rel", "rev"]);
const rdfTypeRelation = /(?:^|\s)(?:rdf:type|http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#type)(?:\s|$)/;

function resource(term: Term) {
  if (term.termType === "BlankNode") return { "@id": "_:" + term.value };
  if (term.termType === "NamedNode") return { "@id": term.value };
  return undefined;
}

function resourceId(value: unknown) {
  if (!value || typeof value !== "object" || !("@id" in value)) return undefined;
  return typeof value["@id"] === "string" ? value["@id"] : undefined;
}

function listValues(value: unknown, lists: Map<string, ListCell>) {
  const id = resourceId(value);
  if (!id || (!lists.has(id) && id !== rdf + "nil")) return [value];
  const seen = new Set<string>();
  const members: unknown[] = [];
  let current = id;
  while (current !== rdf + "nil") {
    const cell = lists.get(current);
    if (!cell?.first || !cell.rest || cell.ambiguous || seen.has(current)) return [value];
    const next = resource(cell.rest)?.["@id"];
    if (!next) return [value];
    seen.add(current);
    members.push(resource(cell.first) ?? cell.first.value);
    current = next;
  }
  return members;
}

function readTree(parser: RdfaParser, tree: Html.Document) {
  const pending: ({ node: Html.ChildNode } | { close: true })[] = [];
  for (let i = tree.childNodes.length - 1; i >= 0; i--) pending.push({ node: tree.childNodes[i]! });
  while (pending.length) {
    const entry = pending.pop()!;
    if ("close" in entry) {
      parser.onTagClose();
      continue;
    }
    const { node } = entry;
    if ("value" in node) parser.onText(node.value);
    if (!("tagName" in node)) continue;
    const attrs = Object.fromEntries(node.attrs.map(attribute => [
      attribute.prefix ? attribute.prefix + ":" + attribute.name : attribute.name, attribute.value,
    ]));
    parser.onTagOpen(node.tagName, attrs);
    pending.push({ close: true });
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push({ node: node.childNodes[i]! });
  }
}

export async function productRdfa(all: Html.Element[], tree: Html.Document, pageUrl: string) {
  if (!all.some(element => element.attrs.some(({ name, prefix, value }) =>
    rdfaDeclarations.has(name) || ((prefix === "xmlns" || name.startsWith("xmlns:")) && value === rdf) ||
    (rdfaRelations.has(name) && rdfTypeRelation.test(value))))) return;
  const items = new Map<string, Item>();
  const types = new Set<string>();
  const lists = new Map<string, ListCell>();
  const parser = new RdfaParser({ baseIRI: pageUrl, contentType: "text/html" }) as
    RdfaParser & Pick<Transform, "on" | "once" | "end">;
  await new Promise<void>((resolve, reject) => {
    parser.on("data", ({ subject, predicate, object }: Triple) => {
      const id = resource(subject)?.["@id"];
      if (!id) return;
      const link = resource(object);
      if (predicate.value === rdf + "first" || predicate.value === rdf + "rest") {
        const cell = lists.get(id) ?? {};
        const name = predicate.value === rdf + "first" ? "first" : "rest";
        const previous = cell[name];
        if (previous && !previous.equals(object)) cell.ambiguous = true;
        else cell[name] = object;
        lists.set(id, cell);
        return;
      }
      const type = predicate.value === rdf + "type" && schema.test(object.value) && object.termType === "NamedNode";
      if (!type && !schema.test(predicate.value)) return;
      const name = type ? "@type" : predicate.value.replace(schema, "");
      if (name !== "@type" && !/^[a-zA-Z][a-zA-Z0-9]*$/.test(name)) return;
      const value = type ? object.value.replace(schema, "") : link ?? object.value;
      if (type) types.add(String(value));
      const node = items.get(id) ?? Object.assign(Object.create(null), { "@id": id });
      const values = node[name];
      if (Array.isArray(values)) values.push(value);
      else node[name] = [value];
      items.set(id, node);
    });
    parser.once("end", resolve);
    parser.once("error", reject);
    readTree(parser, tree);
    parser.end();
  });
  if (![...types].some(checksSchemaType)) return;
  const nested = new Set<string>();
  for (const [id, item] of items) {
    for (const [name, value] of Object.entries(item)) {
      if (!Array.isArray(value)) continue;
      const members = value.flatMap(member => listValues(member, lists));
      if (members.length) item[name] = members;
      else delete item[name];
      if (!nestedProperties.has(name)) continue;
      for (const member of members) {
        const child = resourceId(member);
        if (child && child !== id) nested.add(child);
      }
    }
  }
  const page = new URL(pageUrl);
  page.hash = "";
  const pageIds = new Set([page.href]);
  for (const [id, item] of items) {
    if (Array.isArray(item["@type"]) && item["@type"].some(type => pageTypes.has(type)) &&
      Array.isArray(item.url) && item.url.some(value => resourceId(value) === page.href)) pageIds.add(id);
  }
  const roots: Item[] = [];
  for (const [id, item] of items) {
    const primary = Array.isArray(item["@type"]) && item["@type"].some(type => type === "Product" || type === "ProductGroup") &&
      Array.isArray(item.mainEntityOfPage) && item.mainEntityOfPage.some(value => pageIds.has(resourceId(value) ?? ""));
    if (!nested.has(id) || pageIds.has(id) || primary) roots.push({ "@id": id });
  }
  return { document: { "@graph": roots, items: [...items.values()] }, types };
}
