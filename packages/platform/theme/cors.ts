import { readServiceHost } from "@platform/service/host.ts";
import { resolveServiceAppContext } from "../service/context-port.ts";

export function themeCors(request: Request, locals: unknown, methods: string) {
  const headers = new Headers({ "cache-control": "no-store", vary: "origin" });
  const origin = request.headers.get("origin");
  if (!origin) return headers;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return undefined;
  }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const allowed = resolveServiceAppContext(readServiceHost(locals)).configuration.allowedOrigins;
  if (!local && !allowed.includes(origin)) return undefined;
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-headers", "authorization, content-type, x-editor-ticket");
  headers.set("access-control-allow-methods", methods);
  return headers;
}