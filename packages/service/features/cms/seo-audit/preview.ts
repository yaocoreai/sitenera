import type { BaseAppContext } from "../../../common/app/context.ts";
import type { InspectionOptions } from "./inspect.ts";

export const localPreviewOrigin = "http://localhost:3000";

export function usesLocalPreview(app: Pick<BaseAppContext, "platform" | "configuration">) {
  return app.platform.mode === "development" && !app.configuration.ops;
}

export function auditPageUrl(url: string, localPreview: boolean) {
  if (!localPreview) return url;
  const { pathname, search, hash } = new URL(url);
  return localPreviewOrigin + pathname + search + hash;
}

export function previewInspection(localPreview: boolean): Pick<InspectionOptions, "request" | "previewOrigin"> {
  if (!localPreview) return {};
  return {
    previewOrigin: localPreviewOrigin,
    request(input, init) {
      return fetch(auditPageUrl(input instanceof Request ? input.url : String(input), true), init);
    },
  };
}
