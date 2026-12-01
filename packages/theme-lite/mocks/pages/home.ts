import { defineMockEntry, defineMockPage, defineMockSection } from "@sitenera/demo/mock";

export default defineMockPage({
  export: true,
  path: "/",
  templateKey: "page.default",
  moduleKey: "page",
  entry: defineMockEntry({
    id: "home",
    title: "Sitenera Lite Demo",
    description: "A small example site built with editable Sitenera pages and sections.",
  }),
  slots: {
    "page.main": [
      defineMockSection({ key: "intro", settings: {
        primary: true,
        title: "A small site to start with.",
        description: "Explore an editable Sitenera page, follow a link to the next page, and see how a theme turns content into a website.",
        linkLabel: "About this demo",
        href: "/about",
      } }),
      defineMockSection({ key: "intro", settings: {
        title: "One section, two roles.",
        description: "The same introduction section renders the page heading and this supporting block. Their content and heading levels come from each section’s settings.",
      } }),
    ],
  },
});
