import { requestService } from "../http/function";

export type WarmTarget = { url: string; locale: string };

const path = "admin/cms-seo-audit/";

export const cmsWarmApi = {
  clearCache: () => requestService<{ cloudflareCleared: boolean }>("POST", path + "clear-warm-cache"),
  clearPageCache: (pageId: string) => requestService<{ cloudflareCleared: boolean }>("POST", path + "clear-page-warm-cache", { pageId }),
  targets: (input: { pageId?: string; locale?: string; preparePayload?: "1" }, signal: AbortSignal) =>
    requestService<WarmTarget[]>("GET", path + "warm-targets", input, { signal }),
};
