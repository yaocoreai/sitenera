import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { detailText, log } from "@platform/log/index.ts";
import { frameworkLogoSvg } from "@service/app/maintenance.ts";
import { loadCatalog, type Catalog } from "./catalog.ts";
import { buildDocument } from "./document.ts";
import { buildOverview } from "./overview.ts";
import { renderPage } from "./page.ts";

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const logo = frameworkLogoSvg;

export async function startOpenApi(input: Readonly<{ port: number; host?: string; upstream: string }>) {
  const catalog = await loadCatalog();
  const host = input.host ?? "127.0.0.1";
  const allowed = new Set(catalog.routes.map((route) => `${route.mate.method} ${route.httpPath}`));
  const server = createServer((request, response) => {
    void handle(request, response, catalog, input.upstream, allowed).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "OpenAPI request failed";
      send(response, 500, { error: message });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { server, catalog, host, port: address.port, upstream: input.upstream };
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  catalog: Catalog,
  upstream: string,
  allowed: ReadonlySet<string>,
) {
  const host = request.headers.host ?? "127.0.0.1";
  const url = new URL(request.url ?? "/", `http://${host}`);
  const moduleName = url.searchParams.get("module") ?? undefined;
  if (request.method === "GET" && url.pathname === "/sitenera.svg") {
    response.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600" });
    response.end(logo);
    return;
  }
  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    if (moduleName && !catalog.routes.some((route) => route.mate.module === moduleName)) {
      send(response, 404, { error: "module_not_found" });
      return;
    }
    sendHtml(response, renderPage());
    return;
  }
  if (request.method === "GET" && url.pathname === "/overview.json") {
    if (moduleName && !catalog.routes.some((route) => route.mate.module === moduleName)) {
      send(response, 404, { error: "module_not_found" });
      return;
    }
    send(response, 200, buildOverview(catalog, moduleName));
    return;
  }
  if (request.method === "GET" && (url.pathname === "/openapi.json" || url.pathname.startsWith("/openapi/"))) {
    const selected = url.pathname === "/openapi.json" ? moduleName : decodeURIComponent(url.pathname.slice("/openapi/".length).replace(/\.json$/, ""));
    if (selected && !catalog.routes.some((route) => route.mate.module === selected)) {
      send(response, 404, { error: "module_not_found" });
      return;
    }
    send(response, 200, buildDocument(catalog, { module: selected || undefined, server: `http://${host}/proxy` }));
    return;
  }
  if (url.pathname === "/proxy" || url.pathname.startsWith("/proxy/")) {
    await proxy(request, response, url, upstream, allowed);
    return;
  }
  send(response, 404, { error: "not_found" });
}

async function proxy(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  upstream: string,
  allowed: ReadonlySet<string>,
) {
  const method = request.method ?? "GET";
  const pathname = url.pathname.slice("/proxy".length) || "/";
  if (!methods.has(method) || !allowed.has(`${method} ${pathname}`)) {
    send(response, 404, { error: "route_not_found" });
    return;
  }
  const target = new URL(`${pathname}${url.search}`, upstream);
  const headers = new Headers();
  for (const name of ["cookie", "authorization", "content-type", "accept", "accept-language"]) {
    const value = request.headers[name];
    if (typeof value === "string") headers.set(name, value);
  }
  const tokenCookie = request.headers["x-openapi-cookie"];
  if (!headers.has("cookie") && typeof tokenCookie === "string" && tokenCookie) headers.set("cookie", tokenCookie);
  try {
    const init: RequestInit & { duplex?: "half" } = { method, headers, signal: AbortSignal.timeout(15_000) };
    if (method !== "GET" && method !== "HEAD") {
      init.body = request as unknown as BodyInit;
      init.duplex = "half";
    }
    const proxied = await fetch(target, init);
    response.writeHead(proxied.status, {
      "content-type": proxied.headers.get("content-type") ?? "application/json",
      "x-request-id": proxied.headers.get("x-request-id") ?? "",
    });
    response.end(Buffer.from(await proxied.arrayBuffer()));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upstream request failed";
    send(response, 502, { error: message });
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function sendHtml(response: ServerResponse, body: string) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
}

export async function listenFromEnv() {
  const port = readPort(process.env.OPENAPI_PORT, 3003);
  const upstream = process.env.OPENAPI_UPSTREAM || "http://127.0.0.1:3000";
  const started = await startOpenApi({ port, upstream });
  log.info({
    module: "openapi",
    feature: "server",
    message: detailText({ origin: `http://${started.host}:${started.port}`, upstream, routes: started.catalog.routes.length }),
  });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await new Promise<void>((resolve, reject) => started.server.close((error) => (error ? reject(error) : resolve())));
    process.exitCode = 0;
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  return started;
}

function readPort(value: string | undefined, fallback: number) {
  if (!value) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("OPENAPI_PORT must be an integer port");
  return port;
}
