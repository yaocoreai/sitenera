import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const output = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../generated/admin-openapi.json", import.meta.url));
if (process.argv.length > 3) throw new Error("Usage: export-api.mjs [output.json]");

const openapi = pathToFileURL(resolve("apps/sitenera/scripts/openapi") + "/");
const { loadCatalog } = await import(new URL("catalog.ts", openapi));
const { buildDocument } = await import(new URL("document.ts", openapi));
const catalog = await loadCatalog();
const document = buildDocument({
  ...catalog,
  routes: catalog.routes.filter(({ mate }) => mate.audience === "admin"),
  unbound: [],
}, { server: "/" });
if (!Object.keys(document.paths).length) throw new Error("No Admin routes found");

await mkdir(dirname(output), { recursive: true });
const directory = await mkdtemp(join(dirname(output), ".openapi-"));
try {
  const pending = join(directory, "admin-openapi.json");
  await writeFile(pending, JSON.stringify(document, null, 2) + "\n");
  await rename(pending, output);
} finally {
  await rm(directory, { recursive: true, force: true });
}
console.log(output);
