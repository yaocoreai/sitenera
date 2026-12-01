import { defineMockEntry, defineMockPage, defineMockSection } from "@sitenera/demo/mock";

export default defineMockPage({
  export: true,
  path: "/about",
  templateKey: "page.default",
  moduleKey: "page",
  entry: defineMockEntry({
    id: "about",
    title: "About this demo",
    description: "How Sitenera Lite uses a shared layout, page template, and editable sections.",
  }),
  slots: {
    "page.main": [
      defineMockSection({ key: "intro", settings: {
        primary: true,
        title: "About this demo",
        description: "The homepage and this page share a layout and template. Each page has its own mock content, so you can edit one independently and see the result in the demo.",
        linkLabel: "Back to the homepage",
        href: "/",
      } }),
    ],
  },
});
