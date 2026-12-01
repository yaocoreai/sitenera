type EmbedUrlFact = {
  hosts: readonly string[];
  path: RegExp;
  query: "empty" | { name: string; pattern: RegExp };
};

const embedUrlFacts = {
  youtube: { hosts: ["www.youtube.com", "www.youtube-nocookie.com"], path: /^\/embed\/[A-Za-z0-9_-]{1,128}$/, query: "empty" },
  vimeo: { hosts: ["player.vimeo.com"], path: /^\/video\/\d{1,20}$/, query: "empty" },
  spotify: { hosts: ["open.spotify.com"], path: /^\/embed\/(?:album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/, query: "empty" },
  soundcloud: { hosts: ["w.soundcloud.com"], path: /^\/player\/$/, query: { name: "url", pattern: /^https:\/\/api\.soundcloud\.com\/tracks\/\d{1,20}$/ } },
} as const satisfies Record<string, EmbedUrlFact>;

function embedUrlMatches(fact: EmbedUrlFact, url: URL) {
  if (!(fact.hosts as readonly string[]).includes(url.hostname) || !fact.path.test(url.pathname)) return false;
  if (fact.query === "empty") return url.search === "";
  const params = [...url.searchParams];
  const pair = params[0];
  return params.length === 1 && pair?.[0] === fact.query.name && fact.query.pattern.test(pair[1]);
}

const youtubeHosts = new Set(["www.youtube.com", "youtube.com", "m.youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"]);
const youtubeShortHosts = new Set(["youtu.be"]);
const youtubeIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function youtubePlaybackUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.protocol !== "https:" || url.username || url.password) return "";
  const host = url.hostname.toLowerCase();
  if (!youtubeHosts.has(host) && !youtubeShortHosts.has(host)) return "";
  const parts = url.pathname.split("/").filter(Boolean);
  const id = youtubeShortHosts.has(host)
    ? parts[0]
    : parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "v" || parts[0] === "live"
      ? parts[1]
      : parts[0] === "watch"
        ? url.searchParams.get("v") ?? undefined
        : undefined;
  return id && youtubeIdPattern.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : "";
}

export function isEmbedPlayerUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  return Object.values(embedUrlFacts).some((fact) => embedUrlMatches(fact, url));
}
