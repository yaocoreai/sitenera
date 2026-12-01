type HeaderLink = { href: string; relations: string[]; parameters: Map<string, string[]> };

function* linkValues(header: string) {
  let start = 0, uri = false, quoted = false;
  for (let index = 0; index < header.length; index++) {
    const char = header[index];
    if (quoted && char === "\\") { index++; continue; }
    if (!uri && char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === "<") uri = true;
    if (char === ">") uri = false;
    if (char === "," && !uri) {
      yield header.slice(start, index);
      start = index + 1;
    }
  }
  yield header.slice(start);
}

export function parseLinkHeader(header: string | null): HeaderLink[] {
  if (!header) return [];
  const links: HeaderLink[] = [];
  for (const value of linkValues(header)) {
    const target = /^\s*<([^>]*)>([\s\S]*)$/.exec(value);
    if (!target) continue;
    const attributes = target[2]!.trim();
    const parameters = new Map<string, string[]>();
    const pattern = /\s*;\s*([^\s;="]+)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s;"]+)))?/gy;
    let end = 0;
    for (const match of attributes.matchAll(pattern)) {
      const name = match[1]!.toLowerCase();
      const content = match[2]?.replace(/\\(.)/g, "$1") ?? match[3] ?? "";
      const values = parameters.get(name) ?? [];
      values.push(content);
      parameters.set(name, values);
      end = match.index + match[0].length;
    }
    if (end !== attributes.length || parameters.has("anchor")) continue;
    const relations = (parameters.get("rel")?.[0] ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (relations.length) links.push({ href: target[1]!, relations, parameters });
  }
  return links;
}
