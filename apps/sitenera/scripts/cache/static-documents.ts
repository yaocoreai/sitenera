import { resolve } from "node:path";
import { readServiceOrigins } from "@platform/environment/read.ts";
import { isR2Bucket } from "@platform/storage/r2-contracts.ts";
import { matchesStaticDocumentAddress } from "@platform/theme/static-document-address.ts";
import { staticDocumentAddress, staticDocumentReleaseStatus, switchStaticDocumentRelease } from "@sitenera/service/static-document-release.ts";
import { workersStaticCacheOrigin } from "@sitenera/service/workers-static-cache.ts";
import { stripJsoncComments } from "../jsonc.ts";
import { loadTargetEnv, openCloudflareProxy, readCloudflareConfig, withCloudflareApiToken } from "../maintenance/environment.ts";

const [operation, endpoint, address, confirm, revisionArg, extra] = process.argv.slice(2);
const url = address && staticDocumentAddress(address);
const remote = endpoint === "remote:cloudflare";
const expectedRevision = revisionArg?.match(/^--expected-revision=(none|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];
if (!url || (operation !== "status" && operation !== "rollback" && operation !== "disable" && operation !== "restore") ||
    (!remote && endpoint !== "local:cloudflare" && endpoint !== "direct:cloudflare") ||
    (operation === "status" ? confirm !== undefined || revisionArg !== undefined :
      confirm !== "--yes" || (remote ? !expectedRevision : revisionArg !== undefined)) || extra) {
  throw new Error("Usage: npm run cache:static -- <status|rollback|disable|restore> <local:cloudflare|direct:cloudflare|remote:cloudflare> <url> [--yes] [--expected-revision=<uuid|none> for remote changes]");
}

const root = resolve(import.meta.dirname, "../../../..");
const environment = await loadTargetEnv(root, "cloudflare");
if (remote) {
  const token = process.env.SITENERA_STATIC_ADMIN_TOKEN?.trim();
  if (!token) throw new Error("SITENERA_STATIC_ADMIN_TOKEN must hold a current admin access token");
  if (!readServiceOrigins(environment).includes(url.origin)) {
    throw new Error("Remote static document host must be listed in the Cloudflare SERVICE_ORIGINS");
  }
  const command = operation === "status" ? { operation } : {
    operation, expectedRevision: expectedRevision?.toLowerCase() === "none" ? null : expectedRevision?.toLowerCase(),
  };
  try {
    const response = await fetch(new URL("/_/admin/cms-theme/static-document", url.origin), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ url: url.href, ...command }),
    });
    if (!response.ok) throw new Error("Worker returned HTTP " + response.status);
    const result = await response.json() as { data?: unknown };
    if (result.data === undefined) throw new Error("Worker response did not include the release status");
    process.stdout.write(JSON.stringify({ endpoint, url: url.href, release: result.data }) + "\n");
  } catch (error) {
    if (operation === "status") throw error;
    throw new Error("Static document change was not confirmed. Use the same operation and " + revisionArg + " to retry.", { cause: error });
  }
} else {
  const place = endpoint === "local:cloudflare" ? "local" : "direct";
  if (place === "direct" && operation !== "status") {
    const profile = JSON.parse(stripJsoncComments(await readCloudflareConfig(root, { requirePrivate: true }))) as {
      cache?: { enabled?: boolean };
      env?: { cloudflare?: { cache?: { enabled?: boolean }; vars?: Record<string, unknown> } };
    };
    const cloudflare = profile.env?.cloudflare;
    if ((cloudflare?.cache?.enabled ?? profile.cache?.enabled) ||
        [process.env, environment, cloudflare?.vars ?? {}].some(bindings => workersStaticCacheOrigin(bindings) === url.origin ||
          matchesStaticDocumentAddress(bindings.CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS, url.href))) {
      throw new Error("Use remote:cloudflare on a cache-first profile so the Worker can clear edge responses");
    }
  }
  await withCloudflareApiToken(place === "direct" ? environment.CLOUDFLARE_API_TOKEN : undefined, async () => {
    const proxy = await openCloudflareProxy(root, place);
    try {
      const bucket = proxy.env.STORAGE;
      if (!isR2Bucket(bucket)) throw new Error("STORAGE binding is not configured");
      if (operation !== "status") {
        const target = operation === "disable" ? null : operation === "restore" ? "resume" : "previous";
        await switchStaticDocumentRelease(bucket, url, target);
      }
      const release = await staticDocumentReleaseStatus(bucket, url);
      process.stdout.write(JSON.stringify({ endpoint, url: url.href, release: release ?? null }) + "\n");
    } finally {
      await proxy.dispose();
    }
  });
}
