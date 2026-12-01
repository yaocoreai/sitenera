# Theme Demo

`packages/platform/demo` is the theme development workbench and static demo project. It loads the selected theme's `mocks/` and renders pages with the theme's layouts, templates, and sections. Demo registers the theme manifest and supplies mock queries to the current render. You can start and build it without production environment settings, a database, or Service.

| Command | Purpose |
| --- | --- |
| `npm run dev:demo` | Start the Lite demo at `http://127.0.0.1:4321/` and its workbench at `/_demo`. |
| `npm run build:demo` | Generate HTML, CSS, JavaScript, and referenced local media in `deploy/demo/`. |
| `npm run preview:demo` | Serve the generated files locally to verify the static demo. |

The default `theme-lite` exports a home page and an about page with editable introduction sections. Set `THEME_DIR` on the development or build command to select another theme directory under `packages/`. Set `DEMO_SITE=https://demo.example.com` to supply the canonical origin for the exported pages. Use root-relative URLs such as `/about` and `/assets/logo.png` so links resolve with or without a trailing slash. You can upload the output directory or distribute its contents as a ZIP archive.

## Static delivery and production isolation

The build renders the theme to HTML. A static host serves those files, and interactions such as carousels run in the browser. Publish the contents of `deploy/demo/` at the root of a separate static site.

To build a named theme mock for Cloudflare Pages, run `npm run build:pages -- --mock theme-lite`. The validated output goes to `deploy/theme-mocks/theme-lite/`. To build and publish to an existing Direct Upload project, run `npm run deploy:pages -- --mock theme-lite <pages-project> <branch>`. Set `DEMO_SITE` for a custom canonical origin. The deploy command defaults to the selected project's `pages.dev` origin.

Run `npm run preview:pages -- --mock theme-lite` to serve the existing package locally. A theme with no standalone Astro configuration uses its manifest automatically, so `npm run build:pages -- theme-sitenera` and `npm run preview:pages -- theme-sitenera` use Theme Demo.

Demo depends on production theme code. A theme's `mocks/` can use `@sitenera/demo/mock`. Production code must not import Demo or theme mocks. Standalone, Container, and Cloudflare use their own production output directories. Production builds and container publishing reject marked demo HTML and symlinks pointing to known demo paths. See [Deployment](deployment.md).

## From sections to full pages

1. Create `setting.ts` and `render.astro` under `sections/{key}/`. The workbench discovers sections and previews the defaults from their schemas. Search by label or key and copy the preview URL to reproduce a case. Missing files and invalid definitions are reported in the workbench while other sections remain available. Affected pages also show template diagnostics. Static builds validate that each template has `setting.ts`, `render.astro`, and `slots.astro`.
2. Add a default-exported `defineMockSectionCase()` under `mocks/sections/` to preview empty data or specific references. Set the section `key`, a short lowercase `name`, and a scenario `label`. Set `page` to a mock page path if the section needs entries, bindings, or query results.
3. Use `defineMockPage()` under `mocks/pages/` to declare a URL, template instance, module, entry, and slots. The theme manifest maps the `instanceKey` to the template directory. Use `defineMockSection()` to create section instances. It allocates a three-letter lowercase ID when omitted. Use an explicit unique ID for stable anchors and hide rules. Omit page slots to inherit template slots or pass `[]` to clear them. The workbench's **Slots and settings** panel shows slot sources and resolved settings.
4. Set `export: true` on pages included in the static demo. Build and preview the output. Open the home page and follow the About link to verify navigation. The workbench and development-only scenarios stay in the development project.

## Mock data

A file in `mocks/pages/` can default-export an array of `defineMockPage()` results. Use this to derive a set of routes from a document catalog. An optional `mocks/routes.mjs` declares Astro route patterns and entrypoints relative to `mocks/` for companion static endpoints. The selected theme's `public/` supplies files copied as-is into the export.

Theme fixtures and development tests import definitions and factories from `@sitenera/demo/mock`.

| Location | Contents |
| --- | --- |
| `mocks/site.ts` | `defineMockSite()` declares locales, the shared layout, module overrides, references, and an optional entry query. Other modules use the theme manifest defaults. |
| `mocks/pages/` | `defineMockPage()` declares page URLs, template instances, entries, and layouts. Pages in other locales can use a declared locale prefix. |
| `mocks/data/` | Entries, references, and asset records reused across pages and scenarios. |
| `mocks/sections/` | Named scenarios defined with `defineMockSectionCase()`. |
| `mocks/assets/` | Demo media served at `/assets/…`. Use `encodeURI()` for paths with spaces or non-ASCII characters. List media used only by a query in the page's `assets` field. |

Preview and build share validation for paths, locales, template instances, slots, section IDs, references, and local media. The static build also checks internal links, responsive images, and scripts. If the shared site mock fails to load, the workbench reports the source error and default section previews remain available. A failed build preserves the previous `deploy/demo/` output.

### Mock page example

```ts
import { defineMockEntry, defineMockPage, defineMockSection } from "@sitenera/demo/mock";

export default defineMockPage({
  export: true,
  path: "/sample",
  templateKey: "page.default",
  moduleKey: "page",
  entry: defineMockEntry({ id: "sample", title: "Sample page" }),
  slots: {
    "page.main": [
      defineMockSection({ key: "intro", settings: { primary: true, title: "Sample page" } }),
    ],
  },
});
```

For a page with an image, place the file in the selected theme's demo assets. `defineMockImage()` infers the media type from the extension. Use its `.ref` in an entry or section and register the image with `defineMockRefs()`. `defineMockEntry()` maps title, description, and image into fields and accepts custom fields and a module or detail path. Mock layouts and templates accept slots, settings, bindings, and messages. Use explicit IDs for cross-page references or hide rules. `defineMockEntryQuery()` can paginate fixed results for a module or category. Use custom `queryEntries` for keywords and other filters.

## Code entry points

- [Demo configuration](../packages/platform/demo/astro.config.mjs) selects the theme and defines routes and output paths.
- [Demo build command](../packages/platform/demo/build.mjs) verifies and publishes the static demo.
- [Mock API](../packages/platform/demo/src/mock/index.ts) exports definitions and data factories.
- [Demo catalog](../packages/platform/demo/src/catalog.ts) discovers routes, builds payloads, and reports validation issues.
- [Default theme mock](../packages/theme-lite/mocks/site.ts) supplies the sample site data.
