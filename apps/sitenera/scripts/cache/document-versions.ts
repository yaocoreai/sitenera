import { resolve } from "node:path";
import { migrateDocumentVersions } from "@platform/cache/workers.ts";
import { loadTargetEnv, openCloudflareProxy, withCloudflareApiToken } from "../maintenance/environment.ts";

const [direction, endpoint, epoch, confirm, extra] = process.argv.slice(2);
if ((direction !== "pack" && direction !== "unpack") ||
  (endpoint !== "local:cloudflare" && endpoint !== "direct:cloudflare") || !epoch || confirm !== "--yes" || extra) {
  throw new Error("Usage: npm run cache:versions -- <pack|unpack> <local:cloudflare|direct:cloudflare> <epoch> --yes");
}

const root = resolve(import.meta.dirname, "../../../..");
const place = endpoint === "local:cloudflare" ? "local" : "direct";
const environment = await loadTargetEnv(root, "cloudflare");
await withCloudflareApiToken(place === "direct" ? environment.CLOUDFLARE_API_TOKEN : undefined, async () => {
  const proxy = await openCloudflareProxy(root, place);
  try {
    const result = await migrateDocumentVersions(proxy.env.SERVICE_CACHE, epoch, direction);
    process.stdout.write(JSON.stringify({ endpoint, epoch, ...result }) + "\n");
  } finally {
    await proxy.dispose();
  }
});
