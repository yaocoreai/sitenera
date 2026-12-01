import { asRecord, readString } from "../refs.ts";
import { isJsonLdReference, jsonLdBase, resolveJsonLdId } from "../json-ld-context.ts";
import type { FaqQuestion } from "./collection.ts";

type JsonLdNode = Readonly<Record<string, unknown>>;

const schemaContext = "https://schema.org";
const schemaPrefixes = ["schema:", `${schemaContext}/`, "http://schema.org/"] as const;
type FaqField = "mainEntity" | "name" | "acceptedAnswer" | "text";

export function splitFaqJsonLd(blocks: readonly string[], documentUrl: string) {
  if (!blocks.some((block) => block.includes("FAQPage"))) return { head: blocks, body: [] };

  const bodyIndexes = new Set<number>();
  const idsByBlock = new Map<number, Set<string>>();
  const blocksById = new Map<string, Set<number>>();
  for (const [index, block] of blocks.entries()) {
    if (!block.includes("FAQPage") && !block.includes('"@id"')) continue;
    const ids = new Set<string>();
    for (const [node, base] of nodesIn(JSON.parse(block), documentUrl)) {
      if (typesOf(node).some(isFaqPage)) bodyIndexes.add(index);
      const id = resolveJsonLdId(readString(node["@id"]), base);
      if (!id) continue;
      ids.add(id);
      const linked = blocksById.get(id) ?? new Set<number>();
      linked.add(index);
      blocksById.set(id, linked);
    }
    idsByBlock.set(index, ids);
  }

  const pending = [...bodyIndexes];
  for (let i = 0; i < pending.length; i += 1) {
    for (const id of idsByBlock.get(pending[i]!) ?? []) {
      for (const linked of blocksById.get(id) ?? []) {
        if (bodyIndexes.has(linked)) continue;
        bodyIndexes.add(linked);
        pending.push(linked);
      }
    }
  }
  return {
    head: blocks.filter((_, index) => !bodyIndexes.has(index)),
    body: blocks.filter((_, index) => bodyIndexes.has(index)),
  };
}

export function mergeFaqJsonLd(blocks: readonly string[], questions: readonly FaqQuestion[], documentUrl: string | null = null) {
  const automatic = new Map<string, FaqQuestion>();
  for (const row of questions) {
    const key = questionKey(row.question);
    if (key && row.answer.trim() && !automatic.has(key)) automatic.set(key, row);
  }

  const withAutomaticPage = () => automatic.size ? [...blocks, serialize({
    "@context": schemaContext,
    "@type": "FAQPage",
    mainEntity: [...automatic.values()].map((row) => withAnswer({}, row)),
  })] : blocks;
  if (!blocks.some((block) => block.includes("FAQPage"))) return withAutomaticPage();

  const documents: unknown[] = blocks.map((block) => JSON.parse(block));
  const pages: JsonLdNode[] = [];
  const questionDefinitions = new Map<string, JsonLdNode[]>();
  const bases = new Map<JsonLdNode, string | null>();
  const contexts = new Map<JsonLdNode, readonly unknown[]>();
  const answerDefinitions = new Map<string, JsonLdNode[]>();
  const answerOwners = new Map<string, Set<string | JsonLdNode>>();
  for (const [node, base, context] of nodesIn(documents, documentUrl)) {
    bases.set(node, base);
    contexts.set(node, context);
    if (typesOf(node).some(isFaqPage)) pages.push(node);
    const id = resolveJsonLdId(readString(node["@id"]), base);
    if (id && (readString(schemaField(node, "name")) || schemaField(node, "acceptedAnswer") !== undefined)) {
      const linked = questionDefinitions.get(id) ?? [];
      linked.push(node);
      questionDefinitions.set(id, linked);
    }
    if (id && typeof schemaField(node, "text") === "string") {
      const linked = answerDefinitions.get(id) ?? [];
      linked.push(node);
      answerDefinitions.set(id, linked);
    }
    const answer = asRecord(schemaField(node, "acceptedAnswer"));
    const answerId = answer && resolveJsonLdId(readString(answer["@id"]), jsonLdBase(answer["@context"], base, documentUrl));
    if (answerId) {
      const owners = answerOwners.get(answerId) ?? new Set();
      owners.add(id || node);
      answerOwners.set(answerId, owners);
    }
  }
  const [primary, ...duplicates] = pages;
  if (!primary) return withAutomaticPage();
  const idOf = (node: JsonLdNode) => resolveJsonLdId(readString(node["@id"]), bases.get(node) ?? null);
  const removed = new Map(duplicates.map((node) => [node, typesOf(node).filter((type) => !isFaqPage(type))]));
  const removedIds = [...removed].flatMap(([node, otherTypes]) => otherTypes.length ? [] : [idOf(node)]).filter(Boolean);
  const primaryId = idOf(primary) || removedIds[0];
  const redirectedIds = new Set(removedIds.filter((id) => id !== primaryId));
  const primaryBase = bases.get(primary) ?? null;
  const primaryTerms = JSON.stringify(contextTerms(contexts.get(primary) ?? []));
  const mainEntityKey = schemaFieldKey(primary, "mainEntity");
  const questionPrefix = schemaPrefixes.find((prefix) => mainEntityKey === prefix + "mainEntity") ?? "";

  const seen = new Set<string>();
  const updates = new Map<JsonLdNode, JsonLdNode>();
  const moved = new Set<JsonLdNode>();
  const movedContexts = new Map<JsonLdNode, unknown>();
  const mainEntity: unknown[] = [];

  function updateQuestion(definition: JsonLdNode, row: FaqQuestion) {
    const answer = asRecord(schemaField(definition, "acceptedAnswer"));
    const id = answer ? idOf(answer) : "";
    const linked = answerDefinitions.get(id);
    const owners = answerOwners.get(id)?.size ?? 0;
    if (answer && linked?.length && owners === 1) {
      for (const node of linked) updates.set(node, { ...node, [schemaFieldKey(node, "text")]: row.answer });
      updates.set(definition, withQuestion(definition, row.question, answer));
      return;
    }
    const shared = owners > 1;
    let updated = withAnswer(definition, row, shared);
    if (shared && answer && linked?.length === 1 && linked[0] === answer) {
      const included = [definition["@included"]].flat().filter(asRecord);
      updated = { ...updated, "@included": [...included, answer] };
    }
    updates.set(definition, updated);
  }

  for (const page of pages) {
    const terms = contextTerms(contexts.get(page) ?? []);
    const preserveTerms = page !== primary && terms.length > 0 && JSON.stringify(terms) !== primaryTerms;
    const main = schemaField(page, "mainEntity");
    const entities = Array.isArray(main) ? main : [main];
    for (const entity of entities) {
      if (entity === undefined || entity === null) continue;
      const node = asRecord(entity);
      const id = node ? idOf(node) : "";
      const copies = questionDefinitions.get(id) ?? [];
      const definition = readString(schemaField(node, "name")) ? node : copies.find((copy) => readString(schemaField(copy, "name"))) ?? node;
      const name = questionKey(readString(schemaField(definition, "name")));
      const identity = id ? `id:${id}` : "";
      const key = name ? `name:${name}` : identity || `node:${JSON.stringify(entity)}`;
      if (seen.has(key) || (identity && seen.has(identity))) continue;
      seen.add(key);
      if (identity) seen.add(identity);
      const row = automatic.get(name);
      if (row && definition) {
        const answerCopies = copies.filter((copy) => copy !== definition && schemaField(copy, "acceptedAnswer") !== undefined);
        if (answerCopies.length && schemaField(definition, "acceptedAnswer") === undefined) {
          updates.set(definition, { ...definition, [schemaFieldKey(definition, "name")]: row.question });
        } else {
          updateQuestion(definition, row);
        }
        for (const copy of answerCopies) updateQuestion(copy, row);
      }
      if (node && bases.get(page) !== primaryBase) moved.add(node);
      if (node && preserveTerms && (!isJsonLdReference(node) || /^[^:/]+:(?!\/\/)/.test(id))) {
        const context = contextTerms(contexts.get(node) ?? []);
        const base = bases.get(node) ?? null;
        if (base !== primaryBase) context.push({ "@base": base });
        movedContexts.set(node, context.length === 1 ? context[0] : context);
      }
      mainEntity.push(entity);
    }
  }
  for (const [name, row] of automatic) {
    if (!seen.has(`name:${name}`)) mainEntity.push(withAnswer({ "@type": questionPrefix + "Question" }, row));
  }

  const hasQuestions = mainEntity.length > 0;
  function rewrite(value: unknown, preserveIds = false, inheritedBase = documentUrl, relation = false): unknown {
    if (Array.isArray(value)) return value.map((item) => rewrite(item, preserveIds, inheritedBase, relation)).filter((item) => item !== undefined);
    const node = asRecord(value);
    if (!node) return value;

    let next = updates.get(node) ?? node;
    if (node === primary && hasQuestions) {
      next = { ...next, [mainEntityKey]: mainEntity };
      if (primaryId && !next["@id"]) next = { ...next, "@id": primaryId };
    }
    const otherTypes = node === primary && !hasQuestions ? typesOf(node).filter((type) => !isFaqPage(type)) : removed.get(node);
    if (otherTypes) {
      if (hasQuestions && !otherTypes.length) {
        const reference = relation && primaryId ? { "@id": primaryId } : undefined;
        const included = next["@included"];
        if (![included].flat().some(asRecord)) return reference;
        next = { ...reference, "@context": next["@context"], "@included": included };
      }
      if (!hasQuestions) {
        const fields = { ...next };
        delete fields["@type"];
        delete fields[schemaFieldKey(node, "mainEntity")];
        if (!otherTypes.length && Object.keys(fields).every((key) => key === "@context" || key === "@id")) return undefined;
        next = fields;
      }
      if (otherTypes.length) next = { ...next, "@type": otherTypes.length === 1 ? otherTypes[0] : otherTypes };
    }
    const movedHere = moved.has(node);
    const base = movedHere ? bases.get(node) ?? null : jsonLdBase(node["@context"], inheritedBase, documentUrl);
    const keepIds = preserveIds || movedHere;
    const id = readString(next["@id"]);
    const resolvedId = resolveJsonLdId(id, base);
    if (hasQuestions && primaryId && redirectedIds.has(resolvedId) && isJsonLdReference(node)) next = { ...next, "@id": primaryId };
    else if (keepIds && id) next = { ...next, "@id": resolvedId };
    if (movedContexts.has(node)) next = { ...next, "@context": movedContexts.get(node) };
    return Object.fromEntries(Object.entries(next).flatMap(([key, child]) => {
      const result = key === "@context" ? child : rewrite(child, keepIds, base, !key.startsWith("@"));
      return result === undefined ? [] : [[key, result]];
    }));
  }

  return documents.flatMap((document) => {
    const updated = rewrite(document);
    return updated === undefined ? [] : [serialize(updated)];
  });
}

function* nodesIn(
  value: unknown,
  documentUrl: string | null,
  inheritedBase = documentUrl,
  inheritedContext: readonly unknown[] = [],
): Generator<readonly [JsonLdNode, string | null, readonly unknown[]]> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodesIn(item, documentUrl, inheritedBase, inheritedContext);
    return;
  }
  const node = asRecord(value);
  if (!node) return;
  const local = node["@context"];
  const base = jsonLdBase(local, inheritedBase, documentUrl);
  const context = local === undefined ? inheritedContext : [...inheritedContext, ...[local].flat()];
  yield [node, base, context];
  for (const [key, child] of Object.entries(node)) {
    if (key !== "@context") yield* nodesIn(child, documentUrl, base, context);
  }
}

function contextTerms(context: readonly unknown[]) {
  return context.flatMap((part) => {
    const record = asRecord(part);
    if (!record || !Object.hasOwn(record, "@base")) return [part];
    const { "@base": _base, ...terms } = record;
    return Object.keys(terms).length ? [terms] : [];
  });
}

function typesOf(node: JsonLdNode) {
  return [node["@type"]].flat().filter((type): type is string => typeof type === "string");
}

function isFaqPage(type: string) {
  return type === "FAQPage" || schemaPrefixes.some((prefix) => type === prefix + "FAQPage");
}

function schemaPrefix(node: JsonLdNode) {
  const types = typesOf(node);
  const keys = Object.keys(node);
  return schemaPrefixes.find((prefix) => types.some((type) => type.startsWith(prefix)) || keys.some((key) => key.startsWith(prefix))) ?? "";
}

function schemaFieldKey(node: JsonLdNode, name: FaqField, fallbackPrefix?: string) {
  if (Object.hasOwn(node, name)) return name;
  const prefix = schemaPrefixes.find((value) => Object.hasOwn(node, value + name));
  return (prefix ?? fallbackPrefix ?? schemaPrefix(node)) + name;
}

function schemaField(node: JsonLdNode | undefined, name: FaqField) {
  return node && node[schemaFieldKey(node, name, "")];
}

function questionKey(question: string) {
  return question.normalize().trim().replace(/\s+/g, " ").toLowerCase();
}

function withAnswer(node: JsonLdNode, row: FaqQuestion, detachId = false): JsonLdNode {
  const answer = asRecord(schemaField(node, "acceptedAnswer")) ?? {};
  const prefix = schemaPrefix(answer) || schemaPrefix(node);
  const fields = typeof schemaField(answer, "text") === "string" ? { ...answer } : {};
  if (detachId) delete fields["@id"];
  return withQuestion(node, row.question, {
    ...fields,
    "@type": answer["@type"] ?? prefix + "Answer",
    [schemaFieldKey(answer, "text", prefix)]: row.answer,
  });
}

function withQuestion(node: JsonLdNode, question: string, acceptedAnswer: JsonLdNode): JsonLdNode {
  return {
    ...node,
    "@type": node["@type"] ?? schemaPrefix(node) + "Question",
    [schemaFieldKey(node, "name")]: question,
    [schemaFieldKey(node, "acceptedAnswer")]: acceptedAnswer,
  };
}

function serialize(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}
