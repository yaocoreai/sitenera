import { defineMiddleware } from "astro:middleware";

export const onRequest = defineMiddleware(async ({ url }, next) => {
  const response = await next();
  if (!import.meta.env.DEV || !response.ok || !response.body || !response.headers.get("content-type")?.includes("text/html")) return response;

  try {
    return new Response(await response.arrayBuffer(), response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(`${url.pathname}: ${message}`, {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
});
