// @ts-check
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { assertNoDemoArtifacts } from "../../../../scripts/production-demo-boundary.mjs";

const immutableAssetHeaders = "/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n";

/** @param {string} source @param {string} destination */
function copyThemeAssets(source, destination) {
  const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory());
  /** @type {Array<[string, string]>} */
  const digests = [];
  for (const entry of files) {
    const input = join(entry.parentPath, entry.name);
    const path = relative(source, input);
    if (!entry.isFile() || path.split(/[\\/]/).some(part => part.startsWith("."))) {
      throw new Error(`Invalid public Astro asset: ${path}`);
    }
    const output = join(destination, path);
    const bytes = readFileSync(input);
    if (existsSync(output)) {
      if (!readFileSync(output).equals(bytes)) throw new Error(`Immutable theme asset changed without a new filename: ${path}`);
    } else {
      mkdirSync(dirname(output), { recursive: true });
      copyFileSync(input, output);
    }
    digests.push([path.replaceAll("\\", "/"), createHash("sha256").update(bytes).digest("hex")]);
  }
  return digests;
}

/** @param {string} origin @param {string} buildDirectory @param {string} packageDirectory @param {string} [previousAssets] */
export function preserveCloudflareSameOriginThemeAssets(origin, buildDirectory, packageDirectory, previousAssets) {
  const source = previousAssets ?? join(buildDirectory, "client", "_astro");
  if (!previousAssets) {
    const manifest = join(buildDirectory, "server", "theme-assets.json");
    if (!existsSync(source) || existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).origin === origin) return;
  }
  if (basename(source) !== "_astro" || !existsSync(source)) {
    throw new Error("CLOUDFLARE_THEME_ASSET_PREVIOUS_DIR must point to the previous public build's _astro directory");
  }
  assertNoDemoArtifacts(source);
  const retained = join(packageDirectory, new URL(origin).hostname, "same-origin", "_astro");
  const files = copyThemeAssets(source, retained);
  if (previousAssets && !files.length) throw new Error("The previous public build contains no Astro theme assets");
}

/** @param {string} origin @param {string} buildDirectory @param {string} packageDirectory @param {boolean} [sameOriginRoute] */
export function stageCloudflareThemeAssets(origin, buildDirectory, packageDirectory, sameOriginRoute = false) {
  const host = new URL(origin).hostname;
  const name = "sitenera-assets-" + createHash("sha256").update(host).digest("hex").slice(0, 12);
  const destination = join(packageDirectory, host);
  const source = join(buildDirectory, "client", "_astro");
  const publicDirectory = join(destination, "public");
  const assets = join(publicDirectory, "_astro");
  const digests = copyThemeAssets(source, assets);
  if (!digests.length) throw new Error("The public build contains no Astro theme assets");
  const retained = join(destination, "same-origin", "_astro");
  if (existsSync(retained)) {
    copyThemeAssets(retained, source);
    if (sameOriginRoute) digests.push(...copyThemeAssets(retained, assets));
    const headers = join(buildDirectory, "client", "_headers");
    if (!existsSync(headers)) writeFileSync(headers, immutableAssetHeaders);
  }
  const uniqueDigests = [...new Map(digests)].sort();
  const revision = createHash("sha256").update(JSON.stringify(uniqueDigests)).digest("hex");
  const marker = `/_astro/sitenera-release-${revision}.json`;
  writeFileSync(join(publicDirectory, marker.slice(1)), JSON.stringify({ revision }));
  writeFileSync(join(publicDirectory, "_headers"), immutableAssetHeaders + "  Access-Control-Allow-Origin: *\n");
  writeFileSync(join(destination, "wrangler.json"), JSON.stringify({
    name,
    compatibility_date: "2026-08-27",
    workers_dev: false,
    preview_urls: false,
    routes: [sameOriginRoute ? `${origin}/_astro/*` : { pattern: host, custom_domain: true }],
    assets: { directory: "./public" },
  }, null, 2) + "\n");
  writeFileSync(join(buildDirectory, "server", "theme-assets.json"), JSON.stringify({ origin, marker, revision }) + "\n");
  return { destination, revision, files: uniqueDigests.length };
}
