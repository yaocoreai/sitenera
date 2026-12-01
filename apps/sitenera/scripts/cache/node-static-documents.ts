import { openNodeStaticDocumentStore } from "@sitenera/service/node-static-document-store.ts";
import { staticDocumentAddress, staticDocumentReleaseStatus, switchStaticDocumentRelease } from "@sitenera/service/static-document-release.ts";

const [operation, address, confirm, extra] = process.argv.slice(2);
const url = address && staticDocumentAddress(address);
if (!url || (operation !== "status" && operation !== "rollback" && operation !== "disable" && operation !== "restore") ||
    (operation === "status" ? confirm !== undefined : confirm !== "--yes") || extra) {
  throw new Error("Usage: node static-documents.mjs <status|rollback|disable|restore> <url> [--yes]");
}
const store = openNodeStaticDocumentStore(process.env.CMS_STATIC_DOCUMENT_DIR);
if (!store) throw new Error("CMS_STATIC_DOCUMENT_DIR must be an absolute directory");
if (operation !== "status") {
  const target = operation === "disable" ? null : operation === "restore" ? "resume" : "previous";
  await switchStaticDocumentRelease(store, url, target);
}
const release = await staticDocumentReleaseStatus(store, url);
process.stdout.write(JSON.stringify({ url: url.href, release: release ?? null }) + "\n");
