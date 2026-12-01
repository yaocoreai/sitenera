import { setTimeout as delay } from "node:timers/promises";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { readSitemapAddresses } from "@service/features/cms/seo-audit/sitemap.ts";

type DocumentNode = DefaultTreeAdapterMap["node"];
type RequestKind = "page" | "sitemap" | "robots";

export function parseSiteWarmArgs(argv: readonly string[]) {
  const [address, ...options] = argv;
  const site = new URL(address ?? "");
  if (!/^https?:$/.test(site.protocol) || site.username || site.password) throw new Error("Expected a public HTTP(S) URL");
  const limits = { concurrency: 4, rate: 2 };
  const seen = new Set<string>();
  for (let index = 0; index < options.length; index += 2) {
    const option = options[index];
    const value = Number(options[index + 1]);
    if ((option !== "--concurrency" && option !== "--rate") || seen.has(option) ||
      !Number.isInteger(value) || value < 1 || value > 20) {
      throw new Error("Use --concurrency and --rate with integer values from 1 to 20");
    }
    seen.add(option);
    if (option === "--concurrency") limits.concurrency = value;
    else limits.rate = value;
  }
  return { site, ...limits };
}

export async function warmSite(
  options: ReturnType<typeof parseSiteWarmArgs>,
  report: (message: string) => void,
) {
  const { site, concurrency, rate } = options;
  const origins = new Set([site.origin]);
  const languages = new Set<string>();
  const queue: { url: URL; kind: RequestKind; redirects: number }[] = [];
  const seen = new Set<string>();
  let nextStart = 0;
  let startGate = Promise.resolve();
  let visited = 0;
  const failures: { url: string; reason: string }[] = [];
  const pagesByLanguage = new Map<string, number>();
  let started = 0;
  let completed = 0;

  function enqueue(value: string, base: URL, kind: RequestKind, redirects = 0) {
    const url = URL.parse(value, base);
    if (!url || !origins.has(url.origin) || url.username || url.password) return;
    url.hash = "";
    const key = kind + " " + url.href;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push({ url, kind, redirects });
  }

  function alternate(language: string, href: string, base: URL) {
    const code = language.trim().toLowerCase();
    const url = URL.parse(href, base);
    if (!code || !href || !url || !/^https?:$/.test(url.protocol) || url.username || url.password) return;
    if (code !== "x-default") languages.add(code);
    if (!origins.has(url.origin)) {
      origins.add(url.origin);
      enqueue("/robots.txt", url, "robots");
    }
    enqueue(url.href, base, "page");
  }

  function readPage(body: string, url: URL) {
    let language = "unknown";
    function walk(node: DocumentNode) {
      if ("tagName" in node) {
        const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
        if (node.tagName === "html" && attrs.lang?.trim()) {
          language = attrs.lang.trim().toLowerCase();
          languages.add(language);
        }
        if (node.tagName === "link" && attrs.rel?.toLowerCase().split(/\s+/).includes("alternate") &&
          attrs.hreflang && attrs.href) alternate(attrs.hreflang, attrs.href, url);
        if (node.tagName === "a" && attrs.href && !("download" in attrs)) {
          const link = URL.parse(attrs.href, url);
          if (link && !link.search && !/\.(?:pdf|zip|jpe?g|png|webp|gif|svg|mp[34]|webm)$/i.test(link.pathname) &&
            !/^\/(?:_|_preview_|_setting_)(?:\/|$)/.test(link.pathname)) enqueue(link.href, url, "page");
        }
      }
      if ("childNodes" in node) for (const child of node.childNodes) walk(child);
    }
    walk(parse(body));
    return language;
  }

  async function visit({ url, kind, redirects }: (typeof queue)[number]) {
    try {
      const start = startGate.then(async () => {
        const wait = nextStart - performance.now();
        if (wait > 0) await delay(Math.ceil(wait));
        nextStart = performance.now() + 1000 / rate;
      });
      startGate = start;
      await start;
      report(`GET [${++started}/${queue.length} discovered] ${url.href}`);
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
        headers: kind === "page" ? {
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "sec-fetch-dest": "document",
        } : undefined,
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const target = URL.parse(location, url);
        if (!target || !origins.has(target.origin) || redirects >= 5) throw new Error("Redirect outside site or redirect limit exceeded");
        enqueue(target.href, url, kind, redirects + 1);
        report(`REDIRECT ${response.status} ${url.href} -> ${target.href}`);
        return;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 && kind !== "page") return;
        throw new Error("HTTP " + response.status);
      }
      if (kind === "robots") {
        for (const match of (await response.text()).matchAll(/^sitemap:\s*(\S+)/gim)) enqueue(match[1], url, "sitemap");
        enqueue("/sitemap.xml", url, "sitemap");
      } else if (kind === "sitemap") {
        const addresses: string[] = [];
        const invalid: string[] = [];
        const format = readSitemapAddresses(await response.text(), url.href,
          (address) => addresses.push(address), (evidence) => invalid.push(evidence),
          { alternates: (_, links) => links.forEach((link) => alternate(link.hreflang, link.href, url)) });
        if (invalid.length) throw new Error("Invalid sitemap");
        for (const address of addresses) enqueue(address, url, format === "sitemapindex" ? "sitemap" : "page");
      } else if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type") ?? "")) {
        const language = readPage(await response.text(), url);
        pagesByLanguage.set(language, (pagesByLanguage.get(language) ?? 0) + 1);
        visited++;
        report(`OK [${language}] ${url.href}`);
      } else {
        await response.body?.cancel();
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push({ url: url.href, reason });
      report(`FAIL ${url.href} ${reason}`);
    } finally {
      completed++;
      if (completed % 20 === 0 || completed === queue.length) {
        report(`PROGRESS ${completed}/${queue.length} discovered requests completed | ${visited} pages OK | ${failures.length} failed`);
      }
    }
  }

  report(`Warming ${site.href} | concurrency ${concurrency} | ${rate} requests/sec`);
  enqueue("/robots.txt", site, "robots");
  enqueue("/sitemap.xml", site, "sitemap");
  enqueue(site.href, site, "page");
  let cursor = 0;
  const active = new Set<Promise<void>>();
  while (cursor < queue.length || active.size) {
    while (cursor < queue.length && active.size < concurrency) {
      const task = visit(queue[cursor++]).finally(() => { active.delete(task); });
      active.add(task);
    }
    await Promise.race(active);
  }
  const discoveredLanguages = [...languages].sort();
  return {
    visited,
    failed: failures.length,
    languages: discoveredLanguages,
    pagesByLanguage: Object.fromEntries(
      [...new Set([...discoveredLanguages, ...pagesByLanguage.keys()])].sort()
        .map((language) => [language, pagesByLanguage.get(language) ?? 0]),
    ),
    failures,
  };
}
