import {
  defineSiteManifest,
  defineSiteManifestModule,
  defineSiteManifestPackage,
  defineSiteManifestProperties,
  defineSiteManifestTemplate,
  defineSiteManifestViewport,
} from "@platform/theme/manifest.ts";

export default defineSiteManifest({
  package: defineSiteManifestPackage({
    key: "theme-sitenera",
    name: "Sitenera website",
    version: "1.0.0",
    description: "The Sitenera product website and bilingual documentation.",
  }),
  viewport: defineSiteManifestViewport({
    strategy: "responsive",
    previews: [
      { key: "mobile", label: "Mobile", width: 375, height: 812 },
      { key: "desktop", label: "Desktop", width: 1440, height: 900 },
    ],
  }),
  site: { properties: defineSiteManifestProperties([]) },
  templates: [
    defineSiteManifestTemplate({ key: "page", instanceKey: "page.default", label: "Website page" }),
  ],
  modules: [
    defineSiteManifestModule({
      key: "page",
      name: "Page",
      kind: "page",
      sitemap: true,
      routePrefix: "",
      templateKey: "page.default",
      moduleProperties: [],
      entryProperties: defineSiteManifestProperties([
        { key: "title", label: "Title", type: "text", locale: true, required: true, summary: "title" },
        { key: "description", label: "Description", type: "textarea", locale: true },
        { key: "site_path", label: "Website path", type: "text" },
      ]),
    }),
  ],
});
