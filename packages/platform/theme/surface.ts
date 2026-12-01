import { themeViewportCategory } from "./viewport.ts";

export type ThemeSurface = "live" | "page" | "section";
export type ThemePreviewSurface = ThemeSurface | "theme" | "slots" | "ticket";

export function themePreviewContext(
  url?: URL,
  payload?: { preview?: boolean },
): { surface: ThemePreviewSurface; isPreview: boolean } {
  const isPreview = payload?.preview === true;
  if (url?.pathname !== "/_preview_") return { surface: isPreview ? "ticket" : "live", isPreview };
  const type = url.searchParams.get("type");
  if (type === "section" || type === "theme") return { surface: type, isPreview };
  return { surface: url.searchParams.get("content") === "slots" ? "slots" : "page", isPreview };
}

export const themePreviewEnvironmentId = "cms-preview-environment";

export function themePreviewEnvironmentAttributes(url: URL | undefined, payload: { preview?: boolean }) {
  const { isPreview, surface } = themePreviewContext(url, payload);
  return {
    "data-cms-preview": isPreview ? "1" : undefined,
    "data-cms-preview-surface": isPreview ? surface : undefined,
    "data-cms-viewport-category": isPreview && url?.pathname === "/_preview_"
      ? themeViewportCategory(url.searchParams.get("viewportCategory"))
      : undefined,
  };
}

export function themePreviewAttributes(url: URL | undefined, payload: { preview?: boolean; previewTicket?: string }) {
  return {
    ...themePreviewEnvironmentAttributes(url, payload),
    "data-cms-preview-ticket": payload.preview === true ? payload.previewTicket : undefined,
  };
}

export function themeSurface(url: URL): ThemeSurface {
  const { surface } = themePreviewContext(url);
  return surface === "live" || surface === "section" ? surface : "page";
}

export function isSectionPreview(url: URL, payload: { preview?: boolean; entry?: { id?: string } }): boolean {
  const surface = themeSurface(url);
  if (surface === "section") return true;
  return surface === "page" && !payload.entry?.id;
}

export function isSectionExamplePreview(url: URL, payload: { entry?: { id?: string }; sectionExample?: boolean }): boolean {
  if (themeSurface(url) === "section") return payload.sectionExample === true;
  return themeSurface(url) === "page" && !payload.entry?.id;
}
