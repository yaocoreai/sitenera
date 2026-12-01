import { locales, slugs, url, type Locale } from "../../snippets/content";

const guides = import.meta.glob<{ rawContent: () => string }>("../../docs/{zh,en}/*.md", { eager: true });

export function getStaticPaths() {
  return locales.map((locale) => ({
    params: { guideSearch: url(locale, "docs").slice(1) + "search-index" },
    props: { locale },
  }));
}

export function GET({ props }: { props: { locale: Locale } }) {
  const index = Object.fromEntries(slugs.map((slug) => {
    const document = guides[`../../docs/${props.locale}/${slug}.md`];
    const body = document.rawContent()
      .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
      .replace(/^ {0,3}(`{3,}|~{3,}).*\r?\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, " ")
      .replace(/\]\([^)]+\)/g, "]")
      .replace(/\s+/g, " ");
    return [slug, body.normalize("NFKC").toLocaleLowerCase()];
  }));
  return Response.json(index);
}
