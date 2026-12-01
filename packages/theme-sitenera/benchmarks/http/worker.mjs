import { buildStaticDocumentRelease, serveDocumentRelease, staticDocumentAddress } from "@sitenera/service/static-document-release.ts";

const url = staticDocumentAddress("https://benchmark.invalid/elementor");
const init = new WeakMap();

export default {
  async fetch(request, env) {
    if (!env.STORE) return new Response("No binding", { status: 500 });
    let prepared = init.get(env.STORE);
    if (!prepared) {
      prepared = buildStaticDocumentRelease(env.STORE, url, "fixture", async () => true,
        async () => new Response(env.HTML, { headers: { "content-type": "text/html; charset=utf-8", "x-sitenera-edge-cache": "HIT" } }));
      init.set(env.STORE, prepared);
    }
    await prepared;
    const input = new Request(url, { method: request.method, headers: request.headers });
    return await serveDocumentRelease(input, url, env.STORE, async () => "open", {
      openCache: async () => undefined,
      headTtlMs: 5000,
      bodyTtlMs: 30000,
    }) ?? new Response("Not ready", { status: 503 });
  }
};
