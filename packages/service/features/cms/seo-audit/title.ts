import { attr, textContent } from "./html.ts";
import type { DefaultTreeAdapterTypes as Html } from "parse5";

export function titleIdentity(tags: Html.Element[], all: Html.Element[]) {
  const title = tags.find(el => el.tagName === "title");
  const meta = tags.find(el => el.tagName === "meta" && attr(el, "property")?.toLowerCase() === "og:site_name");
  const marker = all.find(el => attr(el, "data-seo-brand"));
  return { title: title ? textContent(title).trim() : "", brand: (meta && attr(meta, "content")) || (marker && attr(marker, "data-seo-brand")) || "" };
}

type Identity = ReturnType<typeof titleIdentity>;
const normalize = (s: string) => s.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

function titleParts(title: string, brands: Set<string>, url: string) {
  const parts = normalize(title).split(/\s+[-–—]\s+|:\s+|\s*[|｜]\s*/u);
  const address = new URL(url);
  const page = address.searchParams.get("page") ?? address.pathname.match(/\/page\/(\d+)\/?$/)?.[1];
  if (page && parts.length > 1 && parts.at(-1)?.match(/\d+/g)?.join("") === page) parts.pop();
  let suffixes = 0;
  while (parts.length && brands.has(parts.at(-1)!)) { suffixes++; parts.pop(); }
  return { core: parts.join(" | "), suffixes };
}

const words = new Intl.Segmenter(undefined, { granularity: "word" });

export function compareLocalizedTitles(current: Identity, source: Identity, url: string, sourceUrl: string) {
  const brands = new Set([current.brand, source.brand].map(normalize).filter(Boolean));
  const local = titleParts(current.title, brands, url);
  const original = titleParts(source.title, brands, sourceUrl);
  return {
    repeated: local.suffixes > 1,
    shared: local.core === original.core && [...words.segment(local.core)].filter(word => word.isWordLike && /\p{L}/u.test(word.segment)).length >= 2 &&
      !/^[A-Z\d ._-]+$/u.test(current.title.split(/\s*[|｜]\s*/u)[0] ?? ""),
  };
}
