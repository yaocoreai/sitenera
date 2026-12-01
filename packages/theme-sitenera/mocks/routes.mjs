export default [
  { pattern: "/robots.txt", entrypoint: "routes/robots.ts" },
  { pattern: "/[sitemap].xml", entrypoint: "routes/sitemap.ts" },
  { pattern: "/[...guideSearch].json", entrypoint: "routes/search.ts" },
];
