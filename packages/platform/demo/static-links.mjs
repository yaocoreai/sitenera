import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parse } from "parse5";

const links = {
  a: ["href"],
  area: ["href"],
  audio: ["src", "data-src"],
  iframe: ["src"],
  img: ["src", "data-eager-src", "srcset", "data-srcset"],
  script: ["src"],
  source: ["src", "srcset", "data-srcset"],
  track: ["src"],
  video: ["src", "data-src", "poster", "data-poster"],
};
const resourceLinks = new Set(["stylesheet", "icon", "apple-touch-icon", "modulepreload"]);
const pageElements = new Set(["a", "area", "iframe"]);

/** @param {string} directory @param {string} origin @param {(pathname: string) => string | undefined} [copyMockMedia] */
export function checkStaticLinks(directory, origin, copyMockMedia) {
  const files = new Set(readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile())
    .map(entry => "/" + relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/")));
  const issues = [];
  for (const file of [...files]) {
    if (!file.endsWith("/index.html")) continue;
    const path = file.slice(0, -"index.html".length);
    const page = new URL(path, origin);
    const unslashed = path === "/" ? page : new URL(path.slice(0, -1), origin);
    const document = parse(readFileSync(join(directory, file), "utf8"), { sourceCodeLocationInfo: true });
    for (const { value, line, directoryIndex } of addresses(document)) {
      const canonical = URL.parse(value, page);
      if (!canonical || canonical.origin !== page.origin) continue;
      if (!publishedPath(canonical, files, directoryIndex)) {
        const copied = copyMockMedia?.(canonical.pathname);
        if (!copied) {
          issues.push(`${file}:${line}: "${value}" has no file in the static demo.`);
          continue;
        }
        files.add(copied);
      }
      const alternate = URL.parse(value, unslashed);
      if (alternate && !publishedPath(alternate, files, directoryIndex)) {
        issues.push(`${file}:${line}: "${value}" has no file when opened at ${unslashed.pathname}. Use a root-relative URL.`);
      }
    }
  }
  return [...new Set(issues)];
}

function* addresses(node) {
  if (node.attrs) {
    const attributes = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    const isResourceLink = node.tagName === "link"
      && attributes.rel?.split(/\s+/).some(rel => resourceLinks.has(rel.toLowerCase()));
    const names = isResourceLink ? ["href"] : Object.hasOwn(links, node.tagName) ? links[node.tagName] : [];
    for (const name of [...names, ...(attributes["data-search-href"] ? ["data-search-href"] : [])]) {
      const value = attributes[name]?.trim();
      if (!value || value.startsWith("#")) continue;
      const line = node.sourceCodeLocation?.attrs?.[name]?.startLine ?? 1;
      const directoryIndex = pageElements.has(node.tagName) || name === "data-search-href";
      const candidates = name.endsWith("srcset") ? imageCandidates(value) : [value];
      for (const candidate of candidates) yield { value: candidate, line, directoryIndex };
    }
  }
  for (const child of node.childNodes ?? []) yield* addresses(child);
}

function* imageCandidates(value) {
  let rest = value.replace(/^[\s,]+/, "");
  while (rest) {
    const url = /^\S+/.exec(rest)[0];
    const candidate = url.replace(/,+$/, "");
    yield candidate;
    rest = rest.slice(url.length);
    if (candidate === url) {
      const separator = rest.indexOf(",");
      if (separator === -1) break;
      rest = rest.slice(separator + 1);
    }
    rest = rest.replace(/^[\s,]+/, "");
  }
}

function publishedPath(url, files, directoryIndex) {
  const path = decodePath(url.pathname);
  if (files.has(path)) return true;
  if (!directoryIndex) return false;
  return files.has(path.endsWith("/") ? path + "index.html" : path + "/index.html");
}

function decodePath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
