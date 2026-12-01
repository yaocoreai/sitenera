import { markdownLinkDestination, markdownLinkSnippet } from "./link";
import { markdownReferenceDestination, parseMarkdown, type MarkdownTree } from "./syntax";

type Range = { from: number; to: number };
type Edit = Range & { write: (href: string, title: string) => string };
type ExistingLink = Range & { edit: Edit; referenceKey?: string };
type LinkPlan = { edits: Edit[]; referenceKey?: string };
type InlineMarkup = Range & { body?: Range; keepOutsideLink?: true };

const linkBlocks = new Set(["paragraph", "heading", "tableCell"]);
const literalNodes = new Set(["code", "inlineCode", "definition", "html"]);
const styledNodes = new Set(["emphasis", "strong", "delete"]);
const atomicNodes = new Set(["image", "imageReference", "inlineCode"]);
const escapedText = /\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

function rangeOf(node: MarkdownTree | undefined): Range | undefined {
  const from = node?.position?.start?.offset;
  const to = node?.position?.end?.offset;
  if (from !== undefined && to !== undefined) return { from, to };
}

function walk(node: MarkdownTree, action: (node: MarkdownTree) => void) {
  action(node);
  for (const child of node.children ?? []) walk(child, action);
}

export function planMarkdownLinks(source: string, selection: Range): LinkPlan {
  const root = parseMarkdown(source);
  const definitions = new Map<string, MarkdownTree>();
  const blocks: MarkdownTree[] = [];
  let inLiteral = false;
  walk(root, (node) => {
    if (node.type === "definition" && node.identifier && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    const range = rangeOf(node);
    if (!range) return;
    if (node.type === "inlineCode") selection = expandSelectedInlineCode(source, selection, range);
    if (linkBlocks.has(node.type ?? "") && selection.from <= range.to && selection.to >= range.from) blocks.push(node);
    if (literalNodes.has(node.type ?? "") && selection.from >= range.from && selection.to < range.to) inLiteral = true;
  });

  const edits: Edit[] = [];
  for (const block of blocks) {
    const start = rangeOf(block.children?.[0])?.from;
    const end = rangeOf(block.children?.at(-1))?.to;
    if (start === undefined || end === undefined) continue;
    let cursor = Math.max(start, selection.from);
    const last = Math.min(end, selection.to);
    const links: ExistingLink[] = [];
    const markup: InlineMarkup[] = [];
    walk(block, (node) => {
      const link = existingLink(source, node, definitions);
      if (link) links.push(link);
      const inline = inlineMarkup(node);
      if (inline) markup.push(inline);
      if (node.type === "text") collectEscapedText(source, node, markup);
    });
    const direct = links.find((link) => selection.from >= link.from && selection.to <= link.to);
    if (direct) return { edits: [direct.edit], referenceKey: direct.referenceKey };
    if (selection.from === selection.to && markup.some(({ from, to, body, keepOutsideLink }) =>
      (!body || keepOutsideLink) && selection.from > from && selection.from < to)) return { edits: [] };
    if (inLiteral) continue;
    for (const link of links) {
      if (link.to <= cursor || link.from >= last) continue;
      addSelection(source, cursor, link.from, markup, edits);
      edits.push(link.edit);
      cursor = link.to;
    }
    addSelection(source, cursor, last, markup, edits);
  }
  if (!inLiteral && selection.from === selection.to) {
    edits.push({ ...selection, write: markdownLinkWithHref });
  }
  return { edits };
}

function expandSelectedInlineCode(source: string, selection: Range, range: Range): Range {
  if (selection.from >= selection.to || selection.from >= range.to || selection.to <= range.from) return selection;
  const span = source.slice(range.from, range.to);
  const fence = /^`+/.exec(span)?.[0].length ?? 0;
  const content = span.slice(fence, -fence);
  const padded = /^[ \r\n][\s\S]*[ \r\n]$/.test(content) && /[^ \r\n]/.test(content);
  const padding = padded ? 1 + Number(content.startsWith("\r\n")) : 0;
  const endPadding = padded ? 1 + Number(content.endsWith("\r\n")) : 0;
  if (selection.from > range.from + fence + padding || selection.to < range.to - fence - endPadding) return selection;
  return { from: Math.min(selection.from, range.from), to: Math.max(selection.to, range.to) };
}

function inlineMarkup(node: MarkdownTree): InlineMarkup | undefined {
  const range = rangeOf(node);
  if (!range) return;
  if (node.type === "footnoteReference") return { ...range, keepOutsideLink: true };
  if (atomicNodes.has(node.type ?? "")) return range;
  if (!styledNodes.has(node.type ?? "")) return;
  const first = rangeOf(node.children?.[0]);
  const last = rangeOf(node.children?.at(-1));
  if (first && last) return { ...range, body: { from: first.from, to: last.to } };
}

function collectEscapedText(source: string, node: MarkdownTree, markup: InlineMarkup[]) {
  const range = rangeOf(node);
  if (!range) return;
  const text = source.slice(range.from, range.to);
  for (const token of text.matchAll(escapedText)) {
    const from = range.from + token.index;
    markup.push({ from, to: from + token[0].length });
  }
}

function addSelection(source: string, from: number, to: number, markup: readonly InlineMarkup[], edits: Edit[]) {
  if (from >= to) return;
  const partial = markup.find(({ from: start, to: end, body, keepOutsideLink }) =>
    from < end && to > start && (keepOutsideLink
      || (!(from <= start && to >= end) && !(body && from >= body.from && to <= body.to))));
  if (partial) {
    addSelection(source, from, Math.min(to, partial.from), markup, edits);
    if (partial.body) {
      addSelection(source, Math.max(from, partial.body.from), Math.min(to, partial.body.to), markup, edits);
    }
    addSelection(source, Math.max(from, partial.to), to, markup, edits);
    return;
  }
  const raw = source.slice(from, to);
  const label = raw.trim();
  if (!label) return;
  const start = from + raw.length - raw.trimStart().length;
  edits.push({
    from: start,
    to: start + label.length,
    write: (href) => {
      const text = `[${label}](${markdownLinkDestination(href)})`;
      if (!/[\[\]]/.test(label)) return text;
      const nodes = parseMarkdown(text).children?.[0]?.children;
      if (nodes?.length === 1 && nodes[0]?.type === "link") return text;
      const escaped = label.replace(/\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]|[\[\]]/g,
        (token) => token.startsWith("\\") ? token : `\\${token}`);
      return `[${escaped}](${markdownLinkDestination(href)})`;
    },
  });
}

function markdownLinkWithHref(href: string, title: string) {
  return markdownLinkSnippet(title, href);
}

function existingLink(source: string, node: MarkdownTree, definitions: ReadonlyMap<string, MarkdownTree>): ExistingLink | undefined {
  if (node.type !== "link" && node.type !== "linkReference") return;
  const range = rangeOf(node);
  if (!range) return;
  const definition = node.identifier ? definitions.get(node.identifier) : undefined;
  const url = definition?.url ?? node.url;
  const referenceKey = typeof url === "string" && url.startsWith("cms-ref:link-") ? markdownReferenceDestination.exec(url)?.[1] : undefined;
  const afterLabel = rangeOf(node.children?.at(-1))?.to ?? range.from + 1;
  const suffix = source.slice(afterLabel, range.to);
  const inline = /^\s*\]\(\s*(<?)/.exec(suffix);
  let edit: Edit;
  if (node.type === "linkReference") {
    const close = /^\s*\]/.exec(suffix);
    if (!close) return;
    const description = definition?.title?.replace(/[\\"]/g, "\\$&");
    edit = {
      from: afterLabel + close[0].length,
      to: range.to,
      write: (href) => `(${markdownLinkDestination(href)}${description ? ` "${description}"` : ""})`,
    };
  } else if (inline) {
    const from = afterLabel + inline[0].length;
    const angled = inline[1] === "<";
    edit = { from, to: inlineDestinationEnd(source, from, range.to, angled), write: (href) => {
      const destination = markdownLinkDestination(href);
      return angled && destination.startsWith("<") ? destination.slice(1, -1) : destination;
    } };
  } else {
    const label = source.slice(range.from, range.to).replace(/^<|>$/g, "");
    edit = { ...range, write: (href) => markdownLinkSnippet(label, href) };
  }
  return { ...range, edit, referenceKey };
}

function inlineDestinationEnd(source: string, start: number, end: number, angled: boolean) {
  let depth = 0;
  for (let index = start; index < end; index++) {
    const character = source[index];
    if (character === "\\") {
      if (/[\\()<>]/.test(source[index + 1] ?? "")) index++;
      continue;
    }
    if (angled) {
      if (character === ">") return index;
    } else {
      if (depth === 0 && (character === ")" || /\s/.test(character ?? ""))) return index;
      if (character === "(") depth++;
      if (character === ")") depth--;
    }
  }
  return end;
}
