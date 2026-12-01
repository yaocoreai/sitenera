import type { APIRoute } from "astro";
import { serveMedia } from "../media.ts";

export const prerender = false;
export const GET: APIRoute = ({ url }) => serveMedia(url.pathname);
