import { themePreviewEnvironmentId, type ThemePreviewSurface } from "./surface.ts";
import { themeViewportBreakpoints, themeViewportCategory, type ThemeViewportCategory } from "./viewport.ts";

export type { ThemeViewportCategory };

export type ThemeEnvironment = Readonly<{
  preview: Readonly<{
    isPreview: boolean;
    surface: ThemePreviewSurface;
  }>;
  viewport: Readonly<{
    category: ThemeViewportCategory;
  }>;
}>;

const tabletViewport = `(min-width: ${themeViewportBreakpoints.tablet}rem)`;
const desktopViewport = `(min-width: ${themeViewportBreakpoints.desktop}rem)`;
const previewEnvironmentMarker = `script#${themePreviewEnvironmentId}[type="application/json"][data-cms-preview="1"]`;

function previewEnvironment(): { preview: ThemeEnvironment["preview"]; category?: ThemeViewportCategory } {
  const marker = document.querySelector<HTMLScriptElement>(previewEnvironmentMarker) ?? document.documentElement;
  const { cmsPreview, cmsPreviewSurface, cmsViewportCategory } = marker.dataset;
  const surface = cmsPreview === "1" ? cmsPreviewSurface : undefined;
  switch (surface) {
    case "page":
    case "section":
    case "theme":
    case "slots":
      return { preview: { isPreview: true, surface }, category: themeViewportCategory(cmsViewportCategory) };
    case "ticket":
      return { preview: { isPreview: true, surface } };
    default:
      return { preview: { isPreview: false, surface: "live" } };
  }
}

function viewportCategory(tablet: MediaQueryList, desktop: MediaQueryList): ThemeViewportCategory {
  if (desktop.matches) return "desktop";
  return tablet.matches ? "tablet" : "mobile";
}

export function getThemeEnvironment(): ThemeEnvironment {
  const { preview, category } = previewEnvironment();
  return {
    preview,
    viewport: { category: category ?? viewportCategory(window.matchMedia(tabletViewport), window.matchMedia(desktopViewport)) },
  };
}

export function subscribeThemeEnvironment(listener: (environment: ThemeEnvironment) => void): () => void {
  const { preview, category } = previewEnvironment();
  if (category) return () => {};

  const tablet = window.matchMedia(tabletViewport);
  const desktop = window.matchMedia(desktopViewport);
  let current = { preview, viewport: { category: viewportCategory(tablet, desktop) } };
  const onChange = () => {
    const { preview, category } = previewEnvironment();
    const next = { preview, viewport: { category: category ?? viewportCategory(tablet, desktop) } };
    if (
      next.preview.isPreview === current.preview.isPreview
      && next.preview.surface === current.preview.surface
      && next.viewport.category === current.viewport.category
    ) return;
    current = next;
    listener(next);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onChange, { once: true });
  }
  tablet.addEventListener("change", onChange);
  desktop.addEventListener("change", onChange);
  return () => {
    document.removeEventListener("DOMContentLoaded", onChange);
    tablet.removeEventListener("change", onChange);
    desktop.removeEventListener("change", onChange);
  };
}
