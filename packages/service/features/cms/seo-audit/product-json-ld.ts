import { checksSchemaType } from "./rules.ts";

export type Node = Record<string, unknown>;

type TermDefinition = string | null | Node;
type Context = { base: string | null; terms: ReadonlyMap<string, TermDefinition>; previous?: Context };
const emptyContext: Context = { base: null, terms: new Map() };

function record(value: unknown): Node | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Node : undefined;
}

function contextAt(value: unknown, inherited: Context, documentUrl: string, defaultPropagation = true): Context {
  if (value === undefined) return inherited;
  let base = inherited.base;
  let terms = new Map(inherited.terms);
  const propagate = propagates(value, defaultPropagation);
  let previous = propagate ? inherited.previous : inherited.previous ?? inherited;
  for (const item of [value].flat()) {
    if (item === null) {
      base = documentUrl;
      terms = new Map();
      if (propagate) previous = undefined;
    }
    if (typeof item === "string" && /^https?:\/\/schema\.org\/?$/.test(item)) {
      terms.set("@vocab", item.replace(/\/?$/, "/"));
    }
    const local = record(item);
    if (!local) continue;
    const override = local["@base"];
    if (override === null) base = null;
    if (typeof override === "string" && URL.canParse(override, base ?? undefined)) {
      base = new URL(override, base ?? undefined).href;
    }
    const vocab = local["@vocab"];
    if (vocab === null) terms.delete("@vocab");
    if (typeof vocab === "string") {
      const iri = expandedIri(vocab, terms, true, { implicitSchema: false });
      const absolute = /^[a-z][a-z\d+.-]*:/i.test(iri) || iri.startsWith("_:");
      terms.set("@vocab", absolute ? iri : String(absoluteId(iri, base) || base || ""));
    }
    const definitions = new Map(terms);
    const declared = Object.entries(local).filter(([key]) => !key.startsWith("@"));
    for (const [key, term] of declared) {
      if (typeof term === "string" || term === null) definitions.set(key, term);
      const definition = record(term);
      if (definition) definitions.set(key, definition);
    }
    for (const [key] of declared) {
      const definition = definitions.get(key);
      const id = termIdentifier(definition);
      const iri = id === null ? null : expandedIri(key, definitions, true, { declared: local });
      terms.set(key, typeof definition === "object" && definition !== null ? { ...definition, "@id": iri } : iri);
    }
  }
  return { base, terms, previous };
}

function termIdentifier(definition: TermDefinition | undefined) {
  if (typeof definition === "string" || definition === null) return definition;
  const id = record(definition)?.["@id"];
  const reverse = record(definition)?.["@reverse"];
  return typeof id === "string" || id === null ? id : typeof reverse === "string" ? reverse : undefined;
}

function expandedIri(
  term: string,
  terms: Context["terms"],
  useVocabulary: boolean,
  options: { implicitSchema?: boolean; declared?: Node } = {},
) {
  let value = term;
  let suffix = "";
  const visited = new Set<string>();
  while (value && !visited.has(value)) {
    visited.add(value);
    if (value.startsWith("@")) return value + suffix;
    const mapping = useVocabulary ? termIdentifier(terms.get(value)) : undefined;
    if (mapping === null) return "";
    if (mapping !== undefined && mapping !== value) {
      if (!options.declared || !Object.hasOwn(options.declared, value)) return mapping + suffix;
      value = mapping;
      continue;
    }
    const colon = value.indexOf(":");
    if (colon < 0) {
      const vocab = useVocabulary && termIdentifier(terms.get("@vocab"));
      return (vocab || "") + value + suffix;
    }
    if (value.startsWith("//", colon + 1) || value.startsWith("_:")) return value + suffix;
    const prefixName = value.slice(0, colon);
    const definition = terms.get(prefixName);
    const prefix = record(definition)?.["@prefix"] === false ? undefined : termIdentifier(definition);
    if (prefix) {
      suffix = value.slice(colon + 1) + suffix;
      if (!options.declared || !Object.hasOwn(options.declared, prefixName)) return prefix + suffix;
      value = prefix;
      continue;
    }
    if (options.implicitSchema !== false && !terms.has(prefixName) && prefixName === "schema") {
      return "https://schema.org/" + value.slice(colon + 1) + suffix;
    }
    return value + suffix;
  }
  return "";
}

function termName(term: string, terms: Context["terms"]) {
  return expandedIri(term, terms, true).replace(/^https?:\/\/schema\.org\//, "");
}

function schemaFields(source: Node, terms: Context["terms"], reverseBlock = false) {
  const entries = Object.entries(source);
  const directCount = entries.length;
  const fields: { key: string; name: string; value: unknown; nested: boolean; reverseBlock: boolean }[] = [];
  for (const [index, [key, value]] of entries.entries()) {
    const name = termName(key, terms);
    if (name === "@nest") {
      for (const entry of [value].flat()) {
        const node = record(entry);
        if (!node) continue;
        for (const field of Object.entries(node)) entries.push(field);
      }
    } else fields.push({ key, name, value, nested: index >= directCount, reverseBlock });
  }
  return fields;
}

function propagates(context: unknown, fallback: boolean) {
  for (const item of [context].flat()) {
    const setting = record(item)?.["@propagate"];
    if (typeof setting === "boolean") fallback = setting;
  }
  return fallback;
}

export function schemaNodeContext(source: Node, inherited = emptyContext, documentUrl = "") {
  const local = contextAt(source["@context"], inherited, documentUrl);
  let properties = local;
  let descendants = local.previous ?? local;
  const typeEntries = Object.entries(source).filter(([key]) => termName(key, local.terms) === "@type");
  const typeProperties = new Set(typeEntries.map(([key]) => key));
  const declared = typeEntries.flatMap(([, value]) => [value].flat().filter((type): type is string => typeof type === "string"));
  const types = declared.map(type => termName(type, local.terms)).filter(Boolean);
  for (const type of [...new Set(declared)].sort()) {
    const scoped = record(local.terms.get(type))?.["@context"];
    if (scoped === undefined) continue;
    properties = contextAt(scoped, properties, documentUrl);
    if (propagates(scoped, false)) descendants = contextAt(scoped, descendants, documentUrl);
  }
  const fields = schemaFields(source, properties.terms);
  for (const field of fields) {
    if (!field.nested || field.name !== "@type") continue;
    for (const type of [field.value].flat()) {
      if (typeof type === "string") {
        const name = termName(type, local.terms);
        if (name) types.push(name);
      }
    }
  }
  return { properties, descendants, types, typeProperties, fields };
}

export function schemaPropertyContext(property: string, properties: Context, descendants: Context, documentUrl = "") {
  return contextAt(record(properties.terms.get(property))?.["@context"], descendants, documentUrl);
}

function addValue(node: Node, key: string, value: unknown) {
  const previous = node[key];
  if (previous === undefined) {
    node[key] = Array.isArray(value) ? [...value] : value;
  } else if (key !== "@id") {
    const combined = Array.isArray(previous) ? previous : [previous];
    for (const item of Array.isArray(value) ? value : [value]) combined.push(item);
    node[key] = combined;
  }
}

export function hasType(node: Node, type: string) {
  return [node["@type"]].flat().includes(type);
}

function absoluteId(value: unknown, base: string | null) {
  return typeof value === "string" && value.trim() && URL.canParse(value, base ?? undefined)
    ? new URL(value, base ?? undefined).href : value;
}

function coercedValue(value: unknown, coercion: unknown, context: Context) {
  if (coercion === "@json") return { "@value": value, "@type": "@json" };
  return (coercion === "@id" || coercion === "@vocab") && typeof value === "string" && value.trim()
    ? { "@id": absoluteId(expandedIri(value, context.terms, coercion === "@vocab"), context.base) }
    : value;
}

type MapEntry = { context?: Context; type?: string; property?: { name: string; value: unknown }; graphWrapper?: true };

function containerValues(
  value: unknown, definition: Node | undefined, properties: Context, context: Context, documentUrl: string,
  mapEntries: WeakMap<Node, MapEntry>,
) {
  if (!definition) return value;
  const containers = [definition["@container"]].flat();
  const graphContainer = containers.includes("@graph");
  const mode = containers.find(container => container === "@id" || container === "@type" || container === "@index");
  const wrapGraph = (entry: unknown): Node => {
    const wrapper = { "@graph": [entry] };
    mapEntries.set(wrapper, { graphWrapper: true });
    return wrapper;
  };
  if (graphContainer && !mode) return [value].flat().filter(entry => entry != null).map(wrapGraph);
  const map = record(value);
  if (!map) return value;
  if (containers.includes("@language")) {
    return Object.values(map).flat().filter(item => typeof item === "string");
  }
  if (!mode) return value;
  const indexProperty = definition["@index"];
  const mapContext = mode === "@type" ? context.previous ?? context : context;
  return Object.entries(map).flatMap(([key, entries]) => [entries].flat().map(entry => {
    let node = record(entry);
    if (node && graphContainer) {
      const local = contextAt(node["@context"], mapContext, documentUrl);
      const fields = schemaFields(node, local.terms).map(field => field.name);
      if (!fields.includes("@graph") || fields.some(field => !["@context", "@graph", "@id", "@index"].includes(field))) {
        node = wrapGraph(node);
      }
    }
    const name = termName(key, mapContext.terms);
    if (!node || name === "@none") return entry;
    if (mode === "@index") {
      if (typeof indexProperty !== "string" || indexProperty === "@index") return node;
      const property = termName(indexProperty, properties.terms);
      if (!property || property.startsWith("@")) return node;
      const coercion = record(context.terms.get(indexProperty))?.["@type"];
      const indexed = { ...node };
      mapEntries.set(indexed, {
        ...mapEntries.get(node),
        property: { name: property, value: coercedValue(key, coercion, context) },
      });
      return indexed;
    }
    if (mode === "@type") {
      const typed = { ...node };
      const typeScope = record(mapContext.terms.get(key))?.["@context"];
      const scoped = contextAt(typeScope, mapContext, documentUrl, false);
      mapEntries.set(typed, {
        type: name,
        context: contextAt(definition["@context"], scoped, documentUrl),
      });
      return typed;
    }
    const local = contextAt(node["@context"], mapContext, documentUrl);
    if (Object.keys(node).some(property => termName(property, local.terms) === "@id")) return node;
    const identified = { ...node, "@id": absoluteId(expandedIri(key, mapContext.terms, false), mapContext.base) };
    if (mapEntries.get(node)?.graphWrapper) mapEntries.set(identified, { graphWrapper: true });
    return identified;
  }));
}

function graphScope() {
  return { definitions: new Map<string, Node>(), products: new Map<Node, Set<Node>>(), groups: new Set<Node>() };
}

type GraphScope = ReturnType<typeof graphScope>;

export function productJsonLd(documents: unknown[], documentUrl: string) {
  const nodes = new WeakMap<Node, Node>();
  const identities = new WeakMap<Node, Node>();
  const scopes = new WeakMap<Node, GraphScope>();
  const defaultGraph = graphScope();
  const graphScopes = [defaultGraph];
  const namedGraphs = new Map<string, GraphScope>();
  const mapEntries = new WeakMap<Node, MapEntry>();
  const schemaTypes = new Set<string>();
  const checkedSources: Node[] = [];
  const reverseEdges: { source: Node; property: string; target: unknown }[] = [];
  const rootContext: Context = { base: documentUrl, terms: new Map() };
  const pending: { value: unknown; context: Context; scope: GraphScope; documentRoot?: boolean }[] =
    documents.map(value => ({ value, context: rootContext, scope: defaultGraph, documentRoot: true }));
  while (pending.length) {
    const { value, context: inherited, scope, documentRoot } = pending.pop()!;
    if (Array.isArray(value)) {
      for (const child of value) pending.push({ value: child, context: inherited, scope });
      continue;
    }
    const source = record(value);
    if (!source) continue;
    const mapEntry = mapEntries.get(source);
    const { properties, descendants, types, typeProperties, fields } = schemaNodeContext(source, mapEntry?.context ?? inherited, documentUrl);
    const node: Node = Object.create(null);
    const idField = fields.find(field => field.name === "@id" && typeof field.value === "string");
    const id = typeof idField?.value === "string"
      ? absoluteId(expandedIri(idField.value, properties.terms, false), properties.base) : undefined;
    const defaultGraphWrapper = documentRoot && fields.every(({ key, name }) =>
      name === "@graph" || name === "@context" || !/^@|:/.test(expandedIri(key, properties.terms, true)));
    if (typeof id === "string") node["@id"] = id;
    if (mapEntry?.type) types.unshift(mapEntry.type);
    if (types.length) node["@type"] = types;
    if (mapEntry?.property) {
      const { name, value } = mapEntry.property;
      addValue(node, name, value);
      if (record(value)) pending.push({ value, context: properties, scope });
    }
    let childGraph: GraphScope | undefined;
    for (const { key: property, name: key, value: child, nested, reverseBlock } of fields) {
      if (!reverseBlock && !nested && typeProperties.has(property)) continue;
      if (!key || key === "@context" || key === "@type" || key === "@id") continue;
      if (key === "@reverse" && !reverseBlock) {
        const block = record(child);
        if (block) for (const field of schemaFields(block, properties.terms, true)) fields.push(field);
        continue;
      }
      if (reverseBlock && key.startsWith("@")) continue;
      const context = schemaPropertyContext(property, properties, key === "@graph" && mapEntry?.graphWrapper ? properties : descendants, documentUrl);
      const definition = record(properties.terms.get(property));
      const coercion = definition?.["@type"];
      const reversed = reverseBlock !== (typeof definition?.["@reverse"] === "string");
      if (coercion === "@json") {
        if (reversed) continue;
        const literal = { "@value": child, "@type": "@json" };
        nodes.set(literal, literal);
        addValue(node, key, literal);
        continue;
      }
      let data = containerValues(child, definition, properties, context, documentUrl, mapEntries);
      if (coercion === "@id" || coercion === "@vocab") {
        data = Array.isArray(data) ? data.map(value => coercedValue(value, coercion, properties))
          : coercedValue(data, coercion, properties);
      } else if (key === "url") data = [data].flat().map(value => absoluteId(value, properties.base));
      if (reversed) reverseEdges.push({ source, property: key, target: data });
      else addValue(node, key, data);
      if (key !== "@value" && data && typeof data === "object") {
        let childScope = scope;
        if (key === "@graph" && !defaultGraphWrapper) {
          const graphId = typeof id === "string" && id.trim() ? id : undefined;
          childGraph ??= graphId ? namedGraphs.get(graphId) : undefined;
          if (!childGraph) {
            childGraph = graphScope();
            graphScopes.push(childGraph);
            if (graphId) namedGraphs.set(graphId, childGraph);
          }
          childScope = childGraph;
        }
        pending.push({ value: data, context, scope: childScope, documentRoot: documentRoot && key === "@set" });
      }
    }
    if (!Object.hasOwn(node, "@value")) {
      for (const type of types) if (!type.includes("{")) schemaTypes.add(type);
      if (types.some(checksSchemaType)) checkedSources.push(source);
    }
    nodes.set(source, node);
    scopes.set(node, scope);
    if (typeof id !== "string" || !id.trim()) continue;
    const definition: Node = scope.definitions.get(id) ?? Object.create(null);
    for (const [key, child] of Object.entries(node)) addValue(definition, key, child);
    scope.definitions.set(id, definition);
    scopes.set(definition, scope);
    identities.set(node, definition);
  }

  function values(value: unknown, allowLists = true): unknown[] {
    const values: unknown[] = [];
    const pending = [value];
    while (pending.length) {
      const item = pending.pop();
      if (Array.isArray(item)) {
        for (let i = item.length - 1; i >= 0; i--) pending.push(item[i]);
        continue;
      }
      const source = record(item);
      const node = source && nodes.get(source);
      if (node && Object.hasOwn(node, "@value")) {
        if (hasType(node, "@json")) values.push(item);
        else if (typeof node["@value"] !== "object") pending.push(node["@value"]);
      } else if (node && Object.hasOwn(node, "@set")) pending.push(node["@set"]);
      else if (node && Object.hasOwn(node, "@list")) {
        if (allowLists) pending.push(node["@list"]);
      }
      else if (item != null) values.push(item);
    }
    return values;
  }

  function resolve(value: unknown) {
    const source = record(value);
    const node = source && nodes.get(source);
    return node && (identities.get(node) ?? node);
  }

  const reverseProductTargets = new Map<Node, unknown[]>();
  for (const { source, property, target } of reverseEdges) {
    const object = resolve(source);
    if (!object) continue;
    for (const value of values(target, false)) {
      const subject = resolve(value);
      if (!subject || Object.hasOwn(subject, "@value")) continue;
      addValue(subject, property, source);
      if (["offers", "review", "aggregateRating", "isVariantOf"].includes(property) && hasType(subject, "Product")) {
        const targets = reverseProductTargets.get(object) ?? [];
        targets.push(value);
        reverseProductTargets.set(object, targets);
      }
    }
  }

  const visited = new Set<Node>();
  const candidates: { value: unknown; group?: Node }[] = values(documents).map(value => ({ value }));
  while (candidates.length) {
    const { value, group } = candidates.pop()!;
    const node = resolve(value);
    if (!node) continue;
    const { products, groups } = scopes.get(node) ?? defaultGraph;
    if (hasType(node, "Product")) {
      const parents = products.get(node) ?? new Set<Node>();
      if (group) parents.add(group);
      products.set(node, parents);
    }
    if (visited.has(node)) continue;
    visited.add(node);
    for (const child of values([node["@graph"], node["@included"]])) candidates.push({ value: child });
    for (const child of reverseProductTargets.get(node) ?? []) candidates.push({ value: child });
    if (hasType(node, "WebPage") || hasType(node, "ItemPage")) {
      const main = values(node.mainEntity);
      for (const child of main) candidates.push({ value: child });
      if (!main.length && !hasType(node, "CollectionPage")) {
        const subjects = new Map<Node, unknown>();
        for (const child of values(node.about)) {
          const subject = resolve(child);
          if (subject && (hasType(subject, "Product") || hasType(subject, "ProductGroup"))) subjects.set(subject, child);
        }
        if (subjects.size === 1) candidates.push({ value: subjects.values().next().value });
      }
    }
    if (hasType(node, "ProductGroup")) {
      groups.add(node);
      for (const child of values(node.hasVariant)) candidates.push({ value: child, group: node });
    }
  }
  const graphs = graphScopes
    .filter(({ products, groups }) => products.size || groups.size)
    .map(({ products, groups }) => ({ products, groups, values, resolve }));
  const entities = new Set(checkedSources.map(source => resolve(source)!));
  return { graphs, schemaTypes, entities, values, resolve, hasProducts: graphs.some(graph => graph.products.size > 0) };
}
