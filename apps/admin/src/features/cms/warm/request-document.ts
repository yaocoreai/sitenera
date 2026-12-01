export type WarmDocumentResult = {
  status: number | null;
  cache: string | null;
  elapsedMs: number;
  reason: "http" | "content_type" | "timeout" | "network" | null;
};

export async function requestWarmDocument(url: string, signal: AbortSignal): Promise<WarmDocumentResult> {
  signal.throwIfAborted();
  const start = performance.now();
  const timeout = AbortSignal.timeout(30_000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  let status: number | null = null;
  let cache: string | null = null;
  let reason: WarmDocumentResult["reason"] = null;
  try {
    const response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "follow",
      referrerPolicy: "no-referrer",
      headers: { accept: "text/html, application/xhtml+xml" },
      signal: requestSignal,
    });
    status = response.status;
    cache = response.headers.get("x-sitenera-edge-cache");
    if (!response.ok) reason = "http";
    else if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type") ?? "")) reason = "content_type";

    if (reason) await response.body?.cancel();
    else await response.body?.pipeTo(new WritableStream(), { signal: requestSignal });
  } catch {
    signal.throwIfAborted();
    reason = timeout.aborted ? "timeout" : "network";
  }
  return { status, cache, elapsedMs: Math.round(performance.now() - start), reason };
}
