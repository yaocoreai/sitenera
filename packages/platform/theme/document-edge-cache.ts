import { readServiceHost } from "@platform/service/host.ts";
export { documentEdgeCacheStatus } from "@platform/http/cache-control.ts";

const cacheName = "sitenera-public-document-v1";

export function documentEdgeCacheOrigin(locals: unknown, origin: string) {
  const host = readServiceHost(locals);
  const configured = host.environment.CLOUDFLARE_DOCUMENT_EDGE_HOSTS;
  const url = URL.parse(origin);
  if (host.deployment !== "workers" || host.mode !== "production" ||
    !url || url.protocol !== "https:" || typeof configured !== "string" ||
    !configured.split(",").some(name => name.trim().toLowerCase() === url.hostname)) return;
  return url;
}

export async function openDocumentEdgeCache(url: URL, key: string) {
  if (typeof globalThis.caches?.open !== "function") return;

  try {
    const cache = await globalThis.caches.open(cacheName);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    const request = new Request(new URL("/_/cms-document-edge/v1/" + digest, url));
    return {
      async get() {
        try { return await (await cache.match(request))?.text(); } catch { return null; }
      },
      async put(value: string, tags: string, ttl: number) {
        if (!tags || ttl < 1) return;
        try {
          await cache.put(request, new Response(value, { headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${ttl}`,
            "cache-tag": tags,
          } }));
        } catch {
          // KV remains the source of the rendered document if the edge cache is unavailable.
        }
      },
    };
  } catch {
    return undefined;
  }
}
