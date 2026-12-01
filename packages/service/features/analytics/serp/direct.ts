import { parse, type DefaultTreeAdapterTypes as Html } from "parse5";
import type { OrganicResult, SearchTarget } from "./provider.ts";

type Node = Html.Node;
function attr(node: Html.Element, name: string) {
  return node.attrs.find(a => a.name === name)?.value ?? "";
}
function text(node: Node): string {
  if ("value" in node) return node.value;
  return "childNodes" in node ? node.childNodes.map(text).join("") : "";
}

function destination(href: string, origin: URL) {
  if (!href) return null;
  const url = URL.parse(href, origin);
  if (!url) return null;
  let target = url;
  if (url.origin === origin.origin) {
    let raw = "";
    if (origin.hostname === "www.google.com" && url.pathname === "/url")
      raw = url.searchParams.get("q") || url.searchParams.get("url") || "";
    else if (origin.hostname === "www.bing.com" && url.pathname === "/ck/a") {
      const u = url.searchParams.get("u") ?? "";
      if (u.startsWith("a1")) {
        const bytes = atob(u.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
        raw = new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0)));
      }
    }
    const decoded = URL.parse(raw);
    if (!decoded) return null;
    target = decoded;
  }
  return ["http:", "https:"].includes(target.protocol) ? target.href : null;
}

export async function directSearch(target: SearchTarget, _credential: string, signal?: AbortSignal) {
  const google = target.engine === "google";
  const url = new URL(google ? "https://www.google.com/search" : "https://www.bing.com/search");
  url.searchParams.set("q", target.keyword);
  url.searchParams.set(google ? "gl" : "cc", target.country);
  url.searchParams.set(google ? "hl" : "setlang", target.language);
  const response = await fetch(url, { signal, redirect: "error", headers: { accept: "text/html", "accept-language": target.language } });
  if (!response.ok) throw new Error("SERP provider HTTP " + response.status);
  const document = parse(await response.text());
  const results: OrganicResult[] = [];
  function visit(node: Node, inside: boolean, link: string, heading: string) {
    if (results.length >= 10 || !("childNodes" in node)) return;
    const bingResult = !google && "tagName" in node && attr(node, "class").split(/\s+/).includes("b_algo");
    const before = results.length;
    if ("tagName" in node) {
      const id = attr(node, "id");
      if (["tads", "tadsb", "commercial-unit-desktop-top"].includes(id) || node.attrs.some(a => a.name === "data-text-ad")) return;
      inside ||= google ? id === "rso" || id === "search" : bingResult;
      if (node.tagName === "a") link = attr(node, "href");
      if (node.tagName === (google ? "h3" : "h2")) heading = text(node).trim();
      if (inside && link && heading) {
        const result = destination(link, url);
        if (!result) throw new Error("SERP results unavailable.");
        results.push({ rank: results.length + 1, url: result, title: heading });
        return;
      }
    }
    for (const child of node.childNodes) visit(child, inside, link, heading);
    if (bingResult && results.length !== before + 1) throw new Error("SERP results unavailable.");
  }
  visit(document, false, "", "");
  if (!results.length) throw new Error("SERP results unavailable.");
  return { checkedAt: new Date().toISOString(), results };
}
