import { createApp } from "astro/app/entrypoint";
import { registerNodeStaticDocumentRenderer } from "./node-static-document-runtime.ts";

type App = ReturnType<typeof createApp>;
let renderer: App | undefined;
registerNodeStaticDocumentRenderer(request => {
  renderer ??= createApp();
  return renderer.render(request, { addCookieHeader: true });
});

export * from "@astrojs/node/server.js";
