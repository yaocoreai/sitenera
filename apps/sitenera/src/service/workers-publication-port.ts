import type { ServiceConfiguration } from "@service/common/app/context.ts";

type Open = (environment: Readonly<Record<string, unknown>>) => Pick<ServiceConfiguration,
  "homepageWarmRequests" | "pageWarmRequests" | "publishWarmedDocument" | "publishTranslationRelease" | "staticDocumentUrls" | "staticDocumentOrigins" |
  "retireObsoleteStaticDocument" | "manageStaticDocument" | "publishStaticOriginInventory">;
let open: Open | undefined;

export function registerWorkersPublication(openPublication: Open) {
  open = openPublication;
}

export function workersPublication(environment: Readonly<Record<string, unknown>>) {
  return open?.(environment);
}
