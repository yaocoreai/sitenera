import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
const instance = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  script: await readFile(process.env.SITENERA_AUDIT_BUNDLE ?? import.meta.dirname + "/worker.bundle.mjs", "utf8"),
  compatibilityDate: "2026-10-12",
  compatibilityFlags: ["nodejs_compat"],
  host: process.env.SITENERA_AUDIT_HOST ?? "127.0.0.1",
  port: Number(process.env.SITENERA_AUDIT_PORT ?? 4396),
  bindings: { HTML: await readFile(process.env.SITENERA_AUDIT_FIXTURE ?? import.meta.dirname + "/identity.html", "utf8") },
  r2Buckets: ["STORE"],
}));
try {
  console.log((await instance.ready).href);
  if (!process.env.SITENERA_AUDIT_SERVE) {
    for (let i = 0; i < 2; i++) {
      const response = await instance.dispatchFetch("https://benchmark.invalid/elementor", { headers: { "accept-encoding": "identity" } });
      console.log(response.status, response.headers.get("x-sitenera-static-document"), (await response.arrayBuffer()).byteLength);
    }
  } else {
    await new Promise(resolve => process.once("SIGTERM", resolve));
  }
} finally {
  await instance.dispose();
}
