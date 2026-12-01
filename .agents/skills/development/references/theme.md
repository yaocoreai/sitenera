# Theme

Read `docs/architecture-theme.md` first. `packages/platform/theme` is the platform theme contract; any theme can use it. `packages/theme-lite` follows Shopify theme architecture (layout, templates, sections, snippets, assets, and schema). It is replaceable and customizable, and it must implement that contract. It depends only on API-returned data structures and theme content rendering, and operates independently under the contract. Use only `@platform/theme`. Do not incorporate or import Admin or Service logic, read environment variables or Wrangler bindings, or query the database directly. CMS types in `packages/platform/theme` are `any`; Theme uses returned fields and the theme contract, without importing CMS types from Service or Admin. Logging is re-exported from `@platform/theme/log.ts`; do not import `packages/platform/log` directly.

The contract requires `manifest.ts`, `layout/setting.ts`, and `setting.ts`, `render.astro`, and `slots.astro` for each template. Each section provides `setting.ts` and `render.astro`. Build `LayoutDefinition`, `TemplateSchema`, and `SectionSchema` with `defineLayout`, `defineTemplate`, and `defineSection`. Section preview reads `assets/theme.css`. Partial refresh uses the root `data-cms-fragment` marker.

Colors and font sizes are governed by `assets/theme.css` and `layout/setting.ts`. Admin does not use this specification.

Do not write page content into Theme. Before rendering, Platform obtains content through Service and passes it to Theme; Theme and Service share `packages/platform/cache`. `THEME_DIR` selects the theme directory, defaulting to `packages/theme-lite`; theme code does not read that variable. Theme static files default to `packages/theme-lite/assets`.
