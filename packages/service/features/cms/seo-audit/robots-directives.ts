type DirectiveGroup = { agent: string; content: string };

const valueDirectives = new Set(["max-snippet", "max-image-preview", "max-video-preview", "unavailable_after"]);
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function expiryTime(value: string) {
  const iso = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value);
  if (iso) {
    const day = new Date(iso[1] + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== iso[1]) return NaN;
    return Date.parse(iso[2] && !iso[3] ? value + "Z" : value);
  }
  const mailDate = /^(?:[a-z]+,\s*)?(\d{1,2})([ -])([a-z]{3})\2(\d{2}|\d{4}) \d{2}:\d{2}(?::\d{2})? (?:[a-z]{1,5}|[+-]\d{4})$/i.exec(value);
  if (!mailDate) return NaN;
  const month = months.indexOf(mailDate[3]!.toLowerCase());
  const day = Number(mailDate[1]), year = Number(mailDate[4]);
  if (month < 0 || day < 1 || day > new Date(Date.UTC(2000 + year % 400, month + 1, 0)).getUTCDate()) return NaN;
  return Date.parse(value);
}

function* directives(content: string, initialAgent: string, scoped: boolean) {
  let agent = initialAgent;
  const parts = content.split(",");
  for (let index = 0; index < parts.length; index++) {
    let value = parts[index]!.trim();
    const prefix = scoped ? /^([\w*-]+)\s*:\s*(.*)$/.exec(value) : null;
    if (prefix && !valueDirectives.has(prefix[1]!.toLowerCase())) {
      agent = prefix[1]!.toLowerCase();
      value = prefix[2]!;
    }
    const expiry = /^unavailable_after\s*:\s*(.*)$/i.exec(value);
    if (expiry) {
      let date = expiry[1]!;
      if (/^[a-z]+$/i.test(date) && index + 1 < parts.length) {
        const complete = date + "," + parts[index + 1];
        if (Number.isFinite(expiryTime(complete))) {
          date = complete;
          index++;
        }
      }
      yield { agent, value, expiry: expiryTime(date) };
    } else if (!value.includes(":")) yield { agent, value };
  }
}

export function inspectRobotsDirectives(header: string | null, meta: DirectiveGroup[]) {
  const groups = [
    ...directives(header ?? "", "*", true),
    ...meta.flatMap(({ agent, content }) => [...directives(content, agent === "robots" ? "*" : agent, false)]),
  ];
  const blocked = new Set<string>();
  const now = Date.now();
  let googleBlocked = false, nofollow = false, expired: number | undefined;
  for (const { agent, value, expiry } of groups) {
    if (agent !== "*" && agent !== "googlebot" && agent !== "bingbot") continue;
    if (expiry !== undefined) {
      if (agent !== "bingbot" && expiry <= now && (expired === undefined || expiry < expired)) expired = expiry;
      continue;
    }
    const tokens = value.toLowerCase().split(/\s+/);
    if (tokens.includes("none") || tokens.includes("nofollow")) nofollow = true;
    if (!tokens.includes("none") && !tokens.includes("noindex")) continue;
    if (agent !== "bingbot") googleBlocked = true;
    blocked.add(agent === "*" ? value : (agent === "googlebot" ? "Googlebot" : "Bingbot") + " · " + value);
  }
  return { blocked, googleBlocked, nofollow, expired };
}
