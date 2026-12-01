import { defineConfig } from "astro/config";

export default defineConfig({
  site: process.env.SITENERA_SITE_URL || undefined,
  srcDir: ".",
  output: "static",
  devToolbar: { enabled: false },
  trailingSlash: "always",
  server: { host: "127.0.0.1", port: 4387 },
});
