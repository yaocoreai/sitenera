import type { APIRoute } from "astro";
import { exportedPages } from "../catalog.ts";
import { serveMedia } from "../media.ts";

export function getStaticPaths() {
  const files = new Set(exportedPages().flatMap(source => [...source.assets]));
  return Array.from(files, name => ({ params: { file: name } }));
}

export const GET: APIRoute = ({ url }) => serveMedia(url.pathname);
