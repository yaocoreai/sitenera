import parseRobots from "robots-parser";
import type { Finding } from "./inspect.ts";
import { readBody } from "./response.ts";

export type RobotsCache = Map<string, ReturnType<typeof parseRobots>>;

async function readPolicy(origin: string, request: typeof fetch, signal: AbortSignal, previewOrigin?: string) {
  const robotsUrl = origin + "/robots.txt";
  let url = robotsUrl;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await request(url, { redirect: "manual", signal });
    if (response.status === 200) {
      const body = await readBody(response);
      if (/^\s*<(?:!doctype\s+html|html|head|body)(?:\s|>)/i.test(body)) throw new Error("HTML · " + url);
      return parseRobots(robotsUrl, body);
    }
    await response.body?.cancel();
    if (response.status === 404 || response.status === 410) return parseRobots(robotsUrl, "");
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, url);
      if ((next.origin === origin || next.origin === previewOrigin) && !next.username && !next.password) {
        url = origin + next.pathname + next.search;
        continue;
      }
    }
    throw new Error([response.status, url, location].filter(Boolean).join(" · "));
  }
  throw new Error("Too many redirects");
}

async function robotsPolicy(origin: string, request: typeof fetch, signal: AbortSignal, cache?: RobotsCache, previewOrigin?: string) {
  const policy = cache?.get(origin) ?? await readPolicy(origin, request, signal, previewOrigin);
  cache?.set(origin, policy);
  return policy;
}

export async function robotsSitemaps(origin: string, request: typeof fetch, signal: AbortSignal, cache?: RobotsCache, previewOrigin?: string) {
  return (await robotsPolicy(origin, request, signal, cache, previewOrigin)).getSitemaps();
}

export async function inspectRobots(page: string, request: typeof fetch, signal: AbortSignal, cache?: RobotsCache, previewOrigin?: string): Promise<Finding[]> {
  const origin = new URL(page).origin;
  try {
    const policy = await robotsPolicy(origin, request, signal, cache, previewOrigin);
    return ["Googlebot", "Bingbot"].filter(agent => policy.isDisallowed(page, agent)).map(agent => ({
      rule: "Blocked by robots.txt",
      evidence: agent + " · " + origin + "/robots.txt:" + policy.getMatchingLineNumber(page, agent),
    }));
  } catch (error) {
    return [{ rule: "Cannot verify robots.txt", evidence: error instanceof Error ? error.message : origin }];
  }
}
