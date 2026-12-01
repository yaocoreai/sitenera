import { msg } from "@admin/common/i18n";

export function visitWarmFrame(url: string, signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    const target = new URL(url, document.baseURI);
    target.hash = "sitenera-warm";
    frame.src = target.href;

    const timer = window.setTimeout(() => finish(msg("Page load timed out")), 30_000);
    function cleanup() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      frame.remove();
    }
    function finish(reason: string | null) {
      cleanup();
      resolve(reason);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }

    frame.addEventListener("load", () => finish(null), { once: true });
    frame.addEventListener("error", () => finish(msg("Page could not be loaded")), { once: true });
    signal.addEventListener("abort", abort, { once: true });
    document.body.append(frame);
  });
}
