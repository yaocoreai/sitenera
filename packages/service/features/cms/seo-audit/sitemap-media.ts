import { isSitemapAddress, type SitemapMedia } from "./sitemap.ts";
import type { AuditRule } from "./rules.ts";

function mediaUrl(value: string) {
  if (!isSitemapAddress(value)) return;
  const url = new URL(value);
  if (url.username || url.password) return;
  url.hash = "";
  return url.href;
}

function videoIssues(entry: SitemapMedia, page: string) {
  const issues: string[] = [];
  for (const field of ["thumbnail_loc", "title", "description"]) {
    if (!entry.fields.get(field)?.[0]) issues.push("missing video:" + field);
  }
  for (const [field, values] of entry.fields) {
    if (values.length > 1) issues.push("duplicate video:" + field);
    if (entry.nestedFields.has(field)) issues.push("video:" + field + " must contain text");
  }
  const thumbnail = entry.fields.get("thumbnail_loc")?.[0];
  if (thumbnail && !mediaUrl(thumbnail)) issues.push("video:thumbnail_loc must be an absolute HTTP(S) URL");
  const description = entry.fields.get("description")?.[0] ?? "";
  if (description.length > 2048 && [...description].length > 2048) issues.push("video:description exceeds 2,048 characters");
  for (const field of ["content_loc", "player_loc"]) {
    if (!entry.fields.has(field)) continue;
    const url = mediaUrl(entry.fields.get(field)?.[0] ?? "");
    if (!url) issues.push("video:" + field + " must be an absolute HTTP(S) URL");
    else if (url === page) issues.push("video:" + field + " must differ from the enclosing page URL");
  }
  if (!entry.fields.has("content_loc") && !entry.fields.has("player_loc"))
    issues.push("missing video:content_loc or video:player_loc");
  const duration = entry.fields.get("duration")?.[0];
  if (duration !== undefined && (!/^\d+$/.test(duration) || Number(duration) < 1 || Number(duration) > 28800))
    issues.push("video:duration must be an integer from 1 to 28800");
  return issues;
}

function mediaRssIssues(entry: SitemapMedia, page: string | undefined) {
  const issues: string[] = [];
  if (!page) issues.push("missing an absolute HTTP(S) item link");
  if (entry.fields.get("medium")?.[0]?.toLowerCase() !== "video") issues.push("media:content medium must be video");
  for (const [field, limit] of [["title", 100], ["description", 2048]] as const) {
    const value = entry.fields.get(field)?.[0] ?? "";
    if (!value) issues.push("missing media:" + field);
    else if (value.length > limit && [...value].length > limit) issues.push("media:" + field + " exceeds " + limit + " characters");
    if (entry.nestedFields.has(field)) issues.push("media:" + field + " must contain text");
  }
  if (!(entry.fields.get("thumbnail") ?? []).some(mediaUrl)) issues.push("media:thumbnail requires an absolute HTTP(S) URL");
  const content = entry.fields.get("url")?.[0];
  const player = entry.fields.get("player");
  if (content === undefined && !player?.length) issues.push("missing media:content URL or media:player");
  if (content !== undefined) {
    const url = mediaUrl(content);
    if (!url) issues.push("media:content URL must be an absolute HTTP(S) URL");
    else if (url === page) issues.push("media:content URL must differ from the item link");
  }
  if (player?.length && !player.some(value => {
    const url = mediaUrl(value);
    return url && url !== page;
  })) issues.push("media:player requires an absolute HTTP(S) URL different from the item link");
  return issues;
}

export function inspectSitemapMedia(source: string, entries: SitemapMedia[], add: (rule: AuditRule, evidence: string) => void, sitemapUrl: string) {
  const page = mediaUrl(source);
  let images = 0, videos = 0;
  for (const entry of entries) {
    if (entry.kind === "mrss") {
      videos++;
      const issues = mediaRssIssues(entry, page);
      if (issues.length) add("Invalid mRSS video markup", (page ?? sitemapUrl) + " · video " + videos + ": " + issues.join("; "));
    } else if (!page) continue;
    else if (entry.kind === "image") {
      images++;
      const locations = entry.fields.get("loc");
      if (locations?.length !== 1 || !mediaUrl(locations[0]!) || entry.nestedFields.has("loc"))
        add("Invalid image sitemap markup", page + " · image " + images + ": expected one absolute HTTP(S) image:loc");
    } else {
      videos++;
      const issues = videoIssues(entry, page);
      if (issues.length) add("Invalid video sitemap markup", page + " · video " + videos + ": " + issues.join("; "));
    }
  }
  if (images > 1000) add("Invalid image sitemap markup", page + " · more than 1,000 image:image entries");
}
