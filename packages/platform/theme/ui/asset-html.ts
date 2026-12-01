import type { AssetView } from "./media.ts";
import { fileSizeLabel, fileTypeLabel } from "./media.ts";
import { cmsEmbedFrameStyle } from "./rich-text.ts";

export type FileCard = {
  href: string;
  name: string;
  mark: string;
  meta: string;
  external: boolean;
};

export type AssetHtmlOptions = {
  className?: string;
  visualClass?: string;
  label?: string;
  poster?: string;
  controls?: boolean;
  muted?: boolean;
  playsinline?: boolean;
  autoplay?: boolean;
  preload?: "none" | "metadata" | "auto";
  loading?: "eager" | "lazy";
  fetchpriority?: "high";
  embedExtra?: string;
  hold?: boolean;
  href?: string;
};

export function fileCard(input: { href: string; name: string; contentType: string; src: string; byteSize?: number; external: boolean }): FileCard {
  return {
    href: input.href,
    name: input.name,
    mark: fileTypeLabel(input.contentType, input.src),
    meta: input.byteSize === undefined ? "" : fileSizeLabel(input.byteSize),
    external: input.external,
  };
}

export function fileCardHtml(card: FileCard) {
  const mark = card.mark ? escapeHtml(card.mark) : "";
  const meta = card.meta ? `<span class="wu-file_meta">${escapeHtml(card.meta)}</span>` : "";
  const target = card.external ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a class="wu-file" href="${escapeHtml(card.href)}"${target}><span class="wu-file_mark">${mark}</span><span class="wu-file_text"><span class="wu-file_name">${escapeHtml(card.name)}</span>${meta}</span></a>`;
}

export function assetElementHtml(view: AssetView, options: AssetHtmlOptions = {}) {
  if (view.kind === "empty") return "";
  const visual = view.kind === "image" || view.kind === "video" || view.kind === "embed";
  const className = classes(visual ? options.visualClass : undefined, options.className, view.kind === "audio" || view.kind === "link" ? "wu-media" : undefined);
  const label = options.label || viewLabel(view);
  if (view.kind === "image") return imageHtml(view, className, label, options);
  if (view.kind === "video") return videoHtml(view, className, label, options);
  if (view.kind === "embed") return embedHtml(view, className, label, options);
  if (view.kind === "audio") return audioHtml(view, className, label, options);
  if (view.kind === "file") return fileCardHtml(fileCard({ href: options.href || view.src, name: label || view.title, contentType: view.contentType, src: view.src, byteSize: view.byteSize, external: view.external }));
  return linkHtml(view, className, label, options.href || view.src);
}

function viewLabel(view: Exclude<AssetView, { kind: "empty" }>) {
  if (view.kind === "image" || view.kind === "video" || view.kind === "audio") return view.alt;
  return view.title;
}

function imageHtml(view: Extract<AssetView, { kind: "image" }>, className: string, label: string, options: AssetHtmlOptions) {
  const box = view.width && view.height ? ` width="${view.width}" height="${view.height}"` : "";
  const source = options.hold ? ` data-wu-src="${escapeHtml(view.src)}"` : ` src="${escapeHtml(view.src)}"`;
  const priority = options.fetchpriority === "high" ? ` fetchpriority="high"` : "";
  return `<img${classAttr(className)}${source} alt="${escapeHtml(label)}"${box} decoding="async" loading="${options.loading === "eager" ? "eager" : "lazy"}"${priority}>`;
}

function videoHtml(view: Extract<AssetView, { kind: "video" }>, className: string, label: string, options: AssetHtmlOptions) {
  const poster = options.poster || view.poster || "";
  const hold = options.hold === true && poster;
  const type = view.contentType.startsWith("video/") ? ` type="${escapeHtml(view.contentType)}"` : "";
  const box = view.width && view.height ? ` width="${view.width}" height="${view.height}"` : "";
  return `<video${classAttr(className)}${options.controls === false ? "" : " controls"}${options.muted ? " muted" : ""}${options.playsinline ? " playsinline" : ""} preload="${options.preload ?? "metadata"}"${hold ? "" : attr("poster", poster)}${hold ? attr("data-poster", poster) : ""}${options.autoplay ? ` data-autoplay="true"` : ""}${!hold && options.autoplay ? " autoplay" : ""}${box}${attr("aria-label", label)}><source src="${escapeHtml(view.src)}"${type}></video>`;
}

function embedHtml(view: Extract<AssetView, { kind: "embed" }>, className: string, label: string, options: AssetHtmlOptions) {
  const title = label || (view.group === "audio" ? "Audio" : "Video");
  return `<iframe${classAttr(className)} src="${escapeHtml(view.src)}" title="${escapeHtml(title)}" loading="${options.loading === "eager" ? "eager" : "lazy"}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen style="${escapeHtml(cmsEmbedFrameStyle(view.src, view.group, options.embedExtra))}"></iframe>`;
}

function audioHtml(view: Extract<AssetView, { kind: "audio" }>, className: string, label: string, options: AssetHtmlOptions) {
  const type = view.contentType.startsWith("audio/") ? ` type="${escapeHtml(view.contentType)}"` : "";
  return `<audio${classAttr(className)}${options.controls === false ? "" : " controls"} preload="${options.preload ?? "none"}"${attr("aria-label", label)}><source src="${escapeHtml(view.src)}"${type}></audio>`;
}

function linkHtml(view: Extract<AssetView, { kind: "link" }>, className: string, label: string, href: string) {
  const target = view.external ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a${classAttr(className)} href="${escapeHtml(href)}"${target}>${escapeHtml(label || view.title)}</a>`;
}

function classes(...parts: Array<string | undefined>) {
  return [...new Set(parts.flatMap((part) => (part ?? "").split(/\s+/).filter(Boolean)))].join(" ");
}

function classAttr(className: string) {
  return className ? ` class="${escapeHtml(className)}"` : "";
}

function attr(name: string, value: string) {
  return value ? ` ${name}="${escapeHtml(value)}"` : "";
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
