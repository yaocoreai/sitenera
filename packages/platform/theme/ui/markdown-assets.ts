import type { Element, Properties, Root } from "hast";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import type { VFile } from "vfile";

import type { PagePayload } from "../payload.ts";
import { asRecord, assetUrl, findAsset, readString } from "../refs.ts";
import { assetElementHtml, fileCard, fileCardHtml } from "./asset-html.ts";
import { cmsEmbedGroup, resolveEditorLink, safeHref } from "./rich-text.ts";

export type MarkdownAssetKind = "image" | "video" | "audio" | "file";

export type MarkdownAsset = {
  url: string;
  kind: MarkdownAssetKind | "link";
  target?: "_blank";
  alt?: string;
  name?: string;
  contentType?: string;
  byteSize?: number;
  poster?: string;
};

const assetReference = /^cms-ref:([A-Za-z0-9_-]+)$/;
const parkedReference = /^https:\/\/cms-ref\.invalid\/([A-Za-z0-9_-]+)$/;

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

export function markdownAssetsFromDocument(value: unknown, payload?: PagePayload, pageUrl?: string) {
  const assets = new Map<string, MarkdownAsset>();
  const references = asRecord(value)?.references;
  if (!payload || !Array.isArray(references)) return assets;
  for (const item of references) {
    const row = asRecord(item);
    const key = readString(row?.key);
    if (row?.type === "link" && key.startsWith("link-")) {
      const link = resolveEditorLink(row.value, payload, pageUrl);
      if (link) assets.set(key, { kind: "link", url: link.href, target: link.target });
      continue;
    }
    const kind = assetKind(key);
    const asset = kind && readString(row?.reference) === `asset.${kind}` ? findAsset(payload, row) : undefined;
    const url = assetUrl(asset);
    if (!kind || !url) continue;
    assets.set(key, {
      url,
      kind,
      ...(asset?.alt ? { alt: asset.alt } : {}),
      ...(asset?.title ? { name: asset.title } : {}),
      ...(asset?.contentType ? { contentType: asset.contentType } : {}),
      ...(asset?.byteSize === undefined ? {} : { byteSize: asset.byteSize }),
      ...(asset?.poster?.url ? { poster: asset.poster.url } : {}),
    });
  }
  return assets;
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
    const href = asset?.kind === "link" ? safeHref(asset.url) : "";
    if (!href) return node.children ?? [];
    return [{ ...node, properties: { ...node.properties, href, ...(asset?.target ? { target: asset.target, rel: ["noopener", "noreferrer"] } : {}) } }];
  }
  const kind = assetKind(parked[1]);
  const url = asset && asset.kind === kind ? mediaAddress(asset.url) : "";
  if (!asset || !kind || !url) return [];
  const label = propertyText(node.properties?.alt) || propertyText(node.properties?.title) || asset.alt || asset.name || kind;
  if (kind === "file") return [fileLink(node, parked[1], asset, url, label)];
  if (kind === "image") return [htmlElement(assetElementHtml({ kind: "image", src: url, alt: asset.alt || label }))];
  const group = cmsEmbedGroup(url);
  if ((kind === "video" || kind === "audio") && group) {
    return [htmlElement(assetElementHtml({ kind: "embed", src: url, title: label || kind, group }, { loading: "lazy", embedExtra: "width:100%" }))];
  }
  const poster = kind === "video" ? mediaAddress(asset.poster ?? "") : "";
  const contentType = asset.contentType ?? "";
  return [htmlElement(kind === "video"
    ? assetElementHtml({ kind: "video", src: url, alt: label, contentType, ...(poster ? { poster } : {}) })
    : assetElementHtml({ kind: "audio", src: url, alt: label, title: label, contentType }))];
}

function fileLink(node: Walk, key: string, asset: MarkdownAsset, url: string, label: string): Walk {
  const card = fileCard({
    href: url,
    name: label,
    contentType: asset.contentType ?? "",
    src: url,
    byteSize: asset.byteSize,
    external: !url.startsWith("/"),
  });
  if (node.tagName !== "a") return htmlElement(fileCardHtml(card));
  const children = node.children ?? [];
  const text = children.map((child) => child.type === "text" ? child.value ?? "" : "").join("");
  const plain = !children.some((child) => child.type !== "text");
  const placeholder = !text.trim() || text === `cms-ref:${key}` || text === `https://cms-ref.invalid/${key}`;
  if (plain) return htmlElement(fileCardHtml({ ...card, name: placeholder ? label : text }));
  return { ...node, properties: { ...(node.properties ?? {}), href: url } };
}

function htmlElement(html: string): Walk {
  const fragment = parseFragment(html);
  const node = fragment.childNodes.find((child) => child.nodeName !== "#text");
  return node ? hastNode(node) : element("span", {});
}

function hastNode(node: DefaultTreeAdapterTypes.ChildNode): Walk {
  if (node.nodeName === "#text") return { type: "text", value: textValue(node) };
  if (!("attrs" in node)) return { type: "text", value: "" };
  const properties: Properties = {};
  for (const attr of node.attrs) {
    if (attr.name === "class") properties.className = attr.value.split(/\s+/).filter(Boolean);
    else if (attr.value === "" && booleanAttribute(attr.name)) properties[attr.name] = true;
    else properties[attr.name] = attr.value;
  }
  const children = "childNodes" in node ? node.childNodes.flatMap((child) => child.nodeName === "#text" && !textValue(child) ? [] : [hastNode(child)]) : [];
  return { type: "element", tagName: node.nodeName, properties, children };
}

function textValue(node: DefaultTreeAdapterTypes.ChildNode) {
  return "value" in node ? String(node.value) : "";
}

function booleanAttribute(name: string) {
  return name === "allowfullscreen" || name === "controls" || name === "autoplay" || name === "muted" || name === "playsinline";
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
