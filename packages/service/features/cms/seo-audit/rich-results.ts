import { hasType, type Node, type productJsonLd } from "./product-json-ld.ts";
import { articleMarkupRule, type AuditRule } from "./rules.ts";

type Graph = Pick<ReturnType<typeof productJsonLd>, "values" | "resolve">;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function schemaUrl(value: unknown, graph: Graph, base: string) {
  const raw = text(value) || text(graph.resolve(value)?.["@id"]);
  if (!raw || !URL.canParse(raw, base)) return false;
  const url = new URL(raw, base);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

export function schemaImage(value: unknown, graph: Graph, base: string) {
  const item = graph.resolve(value);
  if (item && hasType(item, "ImageObject")) {
    return graph.values([item.url, item.contentUrl]).some(source => schemaUrl(source, graph, base));
  }
  return schemaUrl(value, graph, base);
}

function isoDate(value: unknown) {
  const date = text(value);
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(date) ||
    !Number.isFinite(Date.parse(date))) return false;
  const day = date.slice(0, 10);
  const midnight = new Date(day + "T00:00:00Z");
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === day;
}

function breadcrumbIssues(entity: Node, graph: Graph, base: string) {
  const entries = graph.values(entity.itemListElement).map(graph.resolve);
  const positions = entries.map(entry => {
    const value = graph.values(entry?.position)[0];
    return typeof value === "number" || /^\d+$/.test(text(value)) ? Number(value) : NaN;
  });
  const issues: string[] = [];
  if (entries.length < 2) issues.push("itemListElement must contain at least two ListItems");
  const validPositions = positions.every(position => Number.isSafeInteger(position) && position > 0);
  const distinctPositions = new Set(positions).size === positions.length;
  if (entries.length && (!validPositions || !distinctPositions)) issues.push("positions must be unique positive integers");
  const last = validPositions && distinctPositions
    ? positions.reduce((index, position, current) => position > (positions[index] ?? 0) ? current : index, -1)
    : entries.length - 1;
  for (const [index, entry] of entries.entries()) {
    const label = "itemListElement[" + (index + 1) + "]";
    if (!entry || !hasType(entry, "ListItem")) {
      issues.push(label + " must be a ListItem");
      continue;
    }
    const items = graph.values(entry.item);
    if (!graph.values(entry.name).some(text) && !items.some(item => graph.values(graph.resolve(item)?.name).some(text))) {
      issues.push(label + " is missing name");
    }
    if ((index !== last || items.length) && !items.some(item => schemaUrl(item, graph, base))) {
      issues.push(label + " requires an HTTP(S) item URL");
    }
  }
  return issues;
}

export function inspectRichResults(data: ReturnType<typeof productJsonLd>, base: string, add: (rule: AuditRule, evidence: string) => void) {
  for (const entity of data.entities) {
    if (hasType(entity, "BreadcrumbList")) {
      const issues = breadcrumbIssues(entity, data, base);
      if (issues.length) add("Invalid breadcrumb markup", "BreadcrumbList: " + issues.join("; "));
    }
    if (hasType(entity, "VideoObject")) {
      const issues = [
        ...(!data.values(entity.name).some(text) ? ["missing name"] : []),
        ...(!data.values(entity.thumbnailUrl).some(value => schemaUrl(value, data, base)) ? ["missing a valid thumbnailUrl"] : []),
        ...(!data.values(entity.uploadDate).some(isoDate) ? ["uploadDate must be an ISO 8601 date or date-time"] : []),
      ];
      if (issues.length) add("Invalid video markup", "VideoObject: " + issues.join("; "));
    }
    if (["Article", "NewsArticle", "BlogPosting"].some(type => hasType(entity, type))) {
      const authors = data.values(entity.author).map(data.resolve);
      const modified = data.values(entity.dateModified);
      const issues = [
        ...(!data.values(entity.headline).some(text) ? ["add headline"] : []),
        ...(!data.values(entity.image).some(value => schemaImage(value, data, base)) ? ["add a valid image URL"] : []),
        ...(!data.values(entity.datePublished).some(isoDate) ? ["add an ISO 8601 datePublished"] : []),
        ...(modified.length && !modified.some(isoDate) ? ["dateModified must be an ISO 8601 date or date-time"] : []),
        ...(!authors.some(author => author && (hasType(author, "Person") || hasType(author, "Organization")) &&
          data.values(author.name).some(text)) ? ["add an author with a name"] : []),
      ];
      if (issues.length) add(articleMarkupRule, "Article: " + issues.join("; "));
    }
  }
}
