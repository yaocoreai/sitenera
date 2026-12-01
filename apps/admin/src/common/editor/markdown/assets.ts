import type { Element, Properties, Root } from "hast";
import type { VFile } from "vfile";
import { isEmbedPlayerUrl } from "../embed-url";
import { isMarkdownLinkHref } from "./link";
import { markdownReferenceDestination as assetReference, parseMarkdown, type MarkdownTree } from "./syntax";

export type MarkdownAssetKind = "image" | "video" | "audio" | "file";

export type MarkdownAsset = {
  url: string;
  kind: MarkdownAssetKind | "link";
  target?: "_blank";
  alt?: string;
  name?: string;
};

const parkedReference = /^https:\/\/cms-ref\.invalid\/([A-Za-z0-9_-]+)$/;

export function markdownReferenceKeys(content: string) {
  if (!content.includes("cms-ref:")) return new Set<string>();
  const keys = new Set<string>();
  collectReferenceKeys(parseMarkdown(content), keys);
  return keys;
}

export function stripMarkdownAssetTokens(content: string) {
  const ranges: Array<[number, number, number?, number?]> = [];
  collectTokenRanges(parseMarkdown(content), ranges);
  ranges.sort((left, right) => right[0] - left[0]);
  let next = content;
  for (const [start, end, labelStart, labelEnd] of ranges) {
    const label = labelStart !== undefined && labelEnd !== undefined ? content.slice(labelStart, labelEnd) : " ";
    next = `${next.slice(0, start)}${label}${next.slice(end)}`;
  }
  return next;
}

function collectReferenceKeys(node: MarkdownTree, keys: Set<string>) {
  if (isAssetDestination(node)) {
    const match = assetReference.exec(node.url as string);
    if (match?.[1]) keys.add(match[1]);
  }
  for (const child of node.children ?? []) collectReferenceKeys(child, keys);
}

function collectTokenRanges(node: MarkdownTree, ranges: Array<[number, number, number?, number?]>) {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (isAssetDestination(node) && start !== undefined && end !== undefined) {
    const link = node.type === "link" && typeof node.url === "string" && node.url.startsWith("cms-ref:link-");
    ranges.push(link
      ? [start, end, node.children?.[0]?.position?.start?.offset, node.children?.at(-1)?.position?.end?.offset]
      : [start, end]);
    return;
  }
  for (const child of node.children ?? []) collectTokenRanges(child, ranges);
}

function isAssetDestination(node: MarkdownTree) {
  return (node.type === "link" || node.type === "image" || node.type === "definition") && typeof node.url === "string" && assetReference.test(node.url);
}

type Walk = { type: string; tagName?: string; properties?: Properties; children?: Walk[]; value?: string };

export function parkMarkdownAssetReferences() {
  return (tree: Root) => {
    visit(tree as Walk, (node) => {
      if (node.tagName !== "a" && node.tagName !== "img") return;
      const key = node.tagName === "a" ? "href" : "src";
      const value = propertyText(node.properties?.[key]);
      const match = assetReference.exec(value);
      if (!match?.[1] || !node.properties) return;
      node.properties[key] = `https://cms-ref.invalid/${match[1]}`;
    });
  };
}

export function renderMarkdownAssets() {
  return (tree: Root, file: VFile) => {
    const assets = file.data.assets instanceof Map ? file.data.assets as ReadonlyMap<string, MarkdownAsset> : new Map<string, MarkdownAsset>();
    replaceAssets(tree as Walk, assets);
  };
}

export function markdownAssetSnippet(kind: MarkdownAssetKind, referenceKey: string, label: string) {
  const text = markdownLabel(label) || kind;
  const destination = `cms-ref:${referenceKey}`;
  return kind === "file" ? `[${text}](${destination})` : `![${text}](${destination})`;
}

function markdownLabel(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/[\[\]]/g, "\\$&").replace(/\r?\n/g, " ").trim();
}

function replaceAssets(node: Walk, assets: ReadonlyMap<string, MarkdownAsset>) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    replaceAssets(child, assets);
    const replacement = assetNode(child, assets);
    const next = replacement === undefined ? [child] : replacement;
    return next.flatMap((item) => item.tagName === "p" ? visibleParagraphParts(item) : [item]);
  });
  node.children = node.children.filter((child) => !isEmptyBlock(child));
}

const emptyBlockTags = new Set(["p", "li", "ul", "ol", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"]);

function isEmptyBlock(node: Walk) {
  return Boolean(node.tagName && emptyBlockTags.has(node.tagName) && !blockHasContent(node));
}

function blockHasContent(node: Walk): boolean {
  return (node.children ?? []).some((child) => {
    if (child.type === "text") return Boolean(child.value?.trim());
    if (child.tagName && emptyBlockTags.has(child.tagName)) return blockHasContent(child);
    return true;
  });
}

function visibleParagraphParts(paragraph: Walk) {
  return splitMediaParagraph(paragraph).filter((part) => part.tagName !== "p" || paragraphHasContent(part));
}

function paragraphHasContent(paragraph: Walk) {
  return (paragraph.children ?? []).some((child) => child.type !== "text" || Boolean(child.value?.trim()));
}

function splitMediaParagraph(paragraph: Walk): Walk[] {
  const children = paragraph.children ?? [];
  if (!children.some((child) => isMediaBlock(child.tagName))) return [paragraph];
  const parts: Walk[] = [];
  let inline: Walk[] = [];
  const flush = () => {
    if (inline.some((child) => child.type !== "text" || child.value?.trim())) parts.push({ ...paragraph, children: inline });
    inline = [];
  };
  for (const child of children) {
    if (isMediaBlock(child.tagName)) {
      flush();
      parts.push(child);
      continue;
    }
    inline.push(child);
  }
  flush();
  return parts;
}

function isMediaBlock(tagName: string | undefined) {
  return tagName === "video" || tagName === "audio" || tagName === "iframe";
}

function assetNode(node: Walk, assets: ReadonlyMap<string, MarkdownAsset>): Walk[] | undefined {
  if (node.tagName !== "a" && node.tagName !== "img") return undefined;
  const parked = parkedReference.exec(propertyText(node.properties?.[node.tagName === "a" ? "href" : "src"]));
  if (!parked?.[1]) return undefined;
  const asset = assets.get(parked[1]);
  if (parked[1].startsWith("link-")) {
    if (node.tagName !== "a") return [];
    if (asset?.kind !== "link" || !isMarkdownLinkHref(asset.url)) return node.children ?? [];
    return [{ ...node, properties: { ...node.properties, href: asset.url, ...(asset.target ? { target: asset.target, rel: ["noopener", "noreferrer"] } : {}) } }];
  }
  const kind = assetKind(parked[1]);
  const url = asset && asset.kind === kind ? mediaAddress(asset.url) : "";
  if (!asset || !kind || !url) return [];
  const label = propertyText(node.properties?.alt) || propertyText(node.properties?.title) || asset.alt || asset.name || kind;
  if (kind === "file") return [fileLink(node, parked[1], url, label)];
  if (kind === "image") {
    return [node.tagName === "img"
      ? { ...node, properties: { ...(node.properties ?? {}), src: url, alt: asset.alt || label } }
      : element("img", { src: url, alt: asset.alt || label })];
  }
  if ((kind === "video" || kind === "audio") && isEmbedPlayerUrl(url)) return [embedFrame(url, label, kind)];
  return [kind === "video"
    ? element("video", { controls: true, preload: "metadata", src: url })
    : element("audio", { controls: true, preload: "none", src: url })];
}

function embedFrame(url: string, title: string, kind: "video" | "audio"): Walk {
  return element("iframe", {
    src: url,
    title: title || kind,
    loading: "lazy",
    allow: "accelerometer; autoplay; encrypted-media; picture-in-picture",
    allowFullScreen: true,
    style: `aspect-ratio:${kind === "audio" ? "1 / 1" : "16 / 9"};width:100%`,
  });
}

function fileLink(node: Walk, key: string, url: string, label: string): Walk {
  if (node.tagName !== "a") return element("a", { href: url }, [{ type: "text", value: label }]);
  const properties = { ...(node.properties ?? {}), href: url };
  const children = node.children ?? [];
  const text = children.map((child) => child.type === "text" ? child.value ?? "" : "").join("");
  if (!children.some((child) => child.type !== "text") && (!text.trim() || text === `cms-ref:${key}` || text === `https://cms-ref.invalid/${key}`)) {
    return { ...node, properties, children: [{ type: "text", value: label }] };
  }
  return { ...node, properties };
}

function element(tagName: string, properties: Properties, children: Walk[] = []): Walk {
  return { type: "element", tagName, properties, children };
}

function assetKind(key: string): MarkdownAssetKind | undefined {
  const kind = key.split("-")[0];
  return kind === "image" || kind === "video" || kind === "audio" || kind === "file" ? kind : undefined;
}

function mediaAddress(value: string) {
  const text = value.trim();
  if (text.startsWith("/") && !text.startsWith("//")) return text;
  try {
    const url = new URL(text);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

function propertyText(value: unknown) {
  if (typeof value === "string") return value;
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
}

function visit(node: Walk, handle: (node: Element) => void) {
  if (node.type === "element") handle(node as Element);
  for (const child of node.children ?? []) visit(child, handle);
}
