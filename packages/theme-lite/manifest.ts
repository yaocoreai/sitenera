import {
  defineSiteManifest,
  defineSiteManifestModule,
  defineSiteManifestPackage,
  defineSiteManifestProperties,
  defineSiteManifestTemplate,
  defineSiteManifestViewport,
} from "@platform/theme/manifest.ts";
import { seoContract } from "@platform/theme/seo-contract.ts";

export default defineSiteManifest({
  package: defineSiteManifestPackage({
    key: "theme-lite",
    name: "Sitenera Lite",
    version: "1.0.0",
    description: "A small, editable theme for the Sitenera demo.",
  }),
  viewport: defineSiteManifestViewport({
    strategy: "responsive",
    previews: [
      { key: "mobile", label: "Mobile", width: 375, height: 812 },
      { key: "desktop", label: "Desktop", width: 1440, height: 900 },
    ],
  }),
  site: {
    properties: defineSiteManifestProperties([
      { key: seoContract.site.title, label: "Site title", type: "text", locale: true, required: true },
      { key: seoContract.site.description, label: "Site description", type: "textarea", locale: true },
      { key: seoContract.site.favicon, label: "Favicon", type: "image" },
    ]),
  },
  templates: [
    defineSiteManifestTemplate({ key: "page", instanceKey: "page.default", label: "Page" }),
    defineSiteManifestTemplate({ key: "error", instanceKey: "error", label: "HTTP Error" }),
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
        { key: seoContract.entry.title, label: "Title", type: "text", locale: true, required: true, summary: "title" },
        { key: seoContract.entry.description, label: "Description", type: "textarea", locale: true },
      ]),
    }),
  ],
});
