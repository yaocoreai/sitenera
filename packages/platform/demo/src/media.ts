import { readFile } from "node:fs/promises";
import { lookup } from "mrmime";
import { resolveMockMedia } from "../media-files.mjs";

export function mediaFile(path: string) {
  return resolveMockMedia(__DEMO_MOCKS_DIR__, path);
}

export async function serveMedia(path: string) {
  const media = mediaFile(path);
  if (!media) return new Response("Demo asset not found", { status: 404 });
  return new Response(await readFile(media.file), {
    headers: { "Content-Type": lookup(media.file) || "application/octet-stream" },
  });
}
