import { defineMockEntry, defineMockPage, defineMockSection } from "@sitenera/demo/mock";
import { copy, locales, paths, url } from "../../snippets/content.ts";

const guides = import.meta.glob<{ frontmatter: { title: string; description: string } }>(
  "../../docs/{zh,en}/*.md", { eager: true },
);

export default locales.flatMap(locale => paths.map(path => {
  const text = copy[locale];
  const guide = guides[`../../docs/${locale}/${path.slice(5)}.md`]?.frontmatter;
  const homeTitle = locale === "zh" ? "企业官网与资讯站开源 CMS" : "Open-source CMS for company websites and publications";
  const { title, description } = path === ""
    ? { title: homeTitle, description: text.intro }
    : path === "about"
      ? { title: text.aboutTitle, description: text.aboutIntro }
      : guide ?? { title: text.docsTitle, description: text.docsIntro };
  return defineMockPage({
    path: url(locale, path).replace(/\/$/, "") || "/",
    locale,
    templateKey: "page.default",
    moduleKey: "page",
    export: true,
    entry: defineMockEntry({
      id: locale + "-" + (path.replaceAll("/", "-") || "home"),
      title,
      description,
      fields: { site_path: path },
    }),
    slots: { "page.main": [defineMockSection({ key: path ? "guides" : "home" })] },
  });
}));
