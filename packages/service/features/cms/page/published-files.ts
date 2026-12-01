import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { Database } from "@platform/capability/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { ObjectStorage } from "@platform/storage/contracts.ts";
import { cmsConfigFrom } from "../site/document.ts";

export const publicFilesVersionKey = "cms.site.public-files-version";
const publicationRunPattern = /^[a-f0-9-]{36}$/;
const inlineFileLimit = 32 * 1024;
const cachedFileLimit = 24 * 1024 * 1024;
const cachedFileTtl = 172_800;
const cachedPublicationTtl = 86_400;
export type PublicFileStorage = Pick<ObjectStorage, "get" | "put"> & Partial<Pick<ObjectStorage, "list" | "delete">>;

type PublicationManifest = { run: string; files: Record<string, unknown> };

export async function invalidatePublicFiles(database: Database) {
  await cmsConfigFrom(database).set(publicFilesVersionKey, { value: Date.now() + "-" + crypto.randomUUID() });
}

export async function publicFilesVersion(database: Database) {
  const record = await cmsConfigFrom(database).get(publicFilesVersionKey);
  return typeof record?.value === "string" ? record.value : "initial";
}

function originPrefix(origin: string) {
  return `published-cms/v1/${encodeURIComponent(origin)}/`;
}

function prefix(origin: string, version: string) {
  return originPrefix(origin) + version + "/";
}

export function publicFileCacheKey(origin: string, version: string, path: string) {
  const key = `public-file:v1:${origin}:${version}:${path}`;
  return Buffer.byteLength(key) <= 512 ? key : `public-file:v1:sha256:${createHash("sha256").update(key).digest("hex")}`;
}

export async function readPublishedFile<T>(storage: PublicFileStorage, origin: string, version: string, path: string): Promise<T | undefined> {
  const base = prefix(origin, version);
  const ready = await storage.get(base + "ready");
  if (!ready) return undefined;
  const marker = ready.body ? await new Response(ready.body).text() : "";
  const manifest: PublicationManifest = marker.startsWith("{") ? JSON.parse(marker) : { run: marker, files: {} };
  if (typeof manifest.run !== "string" || !publicationRunPattern.test(manifest.run)) return undefined;
  if (manifest.files && Object.hasOwn(manifest.files, path)) return manifest.files[path] as T;
  const found = await storage.get(base + manifest.run + "/" + path.slice(1) + ".json");
  return found?.body ? await new Response(found.body).json() as T : undefined;
}

export async function publicFilesReady(storage: PublicFileStorage, origin: string, version: string, cache?: Cache) {
  if (cache) return await cache.get(publicFileCacheKey(origin, version, "ready")) === "1";
  const ready = await storage.get(prefix(origin, version) + "ready");
  await ready?.body?.cancel();
  return Boolean(ready);
}

export async function publishPublicFiles(storage: PublicFileStorage, origin: string, version: string, files: Iterable<readonly [string, unknown]>, cache?: Cache) {
  const base = prefix(origin, version);
  const manifest: PublicationManifest = { run: crypto.randomUUID(), files: {} };
  const cachedFiles: [key: string, value: string][] = [];
  let stored = !cache;
  for (const [path, content] of files) {
    const value = JSON.stringify(content);
    const size = Buffer.byteLength(value);
    const rootFile = path === "/sitemap.xml" || path === "/robots.txt";
    if (cache && size <= cachedFileLimit) {
      const key = publicFileCacheKey(origin, version, path);
      if (rootFile) cachedFiles.push([key, value]);
      else await cache.put(key, value, { expirationTtl: cachedFileTtl });
    } else if (rootFile && size <= inlineFileLimit) {
      manifest.files[path] = content;
    } else {
      await storage.put(base + manifest.run + "/" + path.slice(1) + ".json", value, { contentType: "application/json" });
      stored = true;
    }
  }
  if (stored) await storage.put(base + "ready", JSON.stringify(manifest), { contentType: "application/json" });
  if (cache) {
    for (const [key, value] of cachedFiles) await cache.put(key, value, { expirationTtl: cachedFileTtl });
    await cache.put(publicFileCacheKey(origin, version, "ready"), "1", { expirationTtl: cachedPublicationTtl });
  }
}

export async function prunePublishedFiles(storage: PublicFileStorage, origin: string, version: string) {
  if (!storage.list || !storage.delete) return;
  const base = originPrefix(origin);
  const listed = await storage.list({ prefix: base, limit: 100 });
  const cutoff = Date.now() - 86_400_000;
  for (const object of listed.objects) {
    const generation = object.key.slice(base.length).split("/", 1)[0] ?? "";
    if (generation !== version && /^\d{13}-/.test(generation) && Number(generation.slice(0, 13)) < cutoff) {
      await storage.delete(object.key);
    }
  }
}
