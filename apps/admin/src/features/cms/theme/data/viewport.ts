import { defineSiteManifestViewport } from "../../contract/manifest.ts";
import { themeViewportCategory, themeViewportCategoryAtWidth, themeViewportStrategy, themeViewportStrategyFact, type ThemeViewportCategory, type ThemeViewportStrategy } from "../../contract/viewport.ts";
import type { DiyViewport } from "../components/types";
import { msg } from "@admin/common/i18n";

export const THEME_VIEWPORT_MIN_WIDTH = 375;

export type EditorViewportPreset = {
  key: DiyViewport;
  category: ThemeViewportCategory;
  label: string;
  width: number;
  height: number;
};

export type ThemeViewportDefinition = {
  strategy?: ThemeViewportStrategy;
  minWidth?: number;
  maxWidth?: number;
  supported?: { minWidth?: number; maxWidth?: number };
  width?: number;
  height?: number;
  variants?: Array<{ key: string; label?: string; when: { minWidth?: number; maxWidth?: number } }>;
  previews?: Array<{ key: string; label: string; width: number; height: number; category?: ThemeViewportCategory }>;
};

export function normalizeThemeViewport(value: unknown): ThemeViewportDefinition | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(msg("Invalid viewport"));
  const source = value as Record<string, unknown>;
  const strategy = themeViewportStrategy(source.strategy === undefined ? "responsive" : source.strategy);
  if (!strategy) throw new Error(msg("Invalid viewport"));
  const strategyFact = themeViewportStrategyFact(strategy);
  const minWidth = requiredWidth(source, "minWidth");
  const maxWidth = requiredWidth(source, "maxWidth");
  const width = requiredWidth(source, "width");
  const height = requiredWidth(source, "height");
  if (minWidth !== undefined && maxWidth !== undefined && minWidth > maxWidth) throw new Error(msg("Invalid viewport"));
  if (strategyFact.requiresWidth && width === undefined) throw new Error(msg("Invalid viewport"));
  if (!strategyFact.allowsWidth && width !== undefined) throw new Error(msg("Invalid viewport"));
  const supported = source.supported === undefined ? undefined : supportedWidths(source.supported);
  const variants = strategyFact.readsVariants ? viewportVariants(source.variants) : undefined;
  const previews = source.previews === undefined ? undefined : viewportPreviews(source.previews);
  const definition = {
    strategy,
    ...(minWidth === undefined ? {} : { minWidth }),
    ...(maxWidth === undefined ? {} : { maxWidth }),
    ...(supported === undefined ? {} : { supported }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(variants === undefined ? {} : { variants }),
    ...(previews === undefined ? {} : { previews }),
  };
  try {
    const viewport = defineSiteManifestViewport(definition);
    return { ...viewport, previews: [...viewport.previews] };
  } catch {
    throw new Error(msg("Invalid viewport"));
  }
}

function requiredWidth(source: Record<string, unknown>, key: string) {
  if (source[key] === undefined) return undefined;
  const width = positiveWidth(source[key]);
  if (width === undefined) throw new Error(msg("Invalid viewport"));
  return width;
}

function positiveWidth(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function supportedWidths(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(msg("Invalid viewport"));
  const source = value as Record<string, unknown>;
  const minWidth = requiredWidth(source, "minWidth");
  const maxWidth = requiredWidth(source, "maxWidth");
  if (minWidth !== undefined && maxWidth !== undefined && minWidth > maxWidth) throw new Error(msg("Invalid viewport"));
  return {
    ...(minWidth === undefined ? {} : { minWidth }),
    ...(maxWidth === undefined ? {} : { maxWidth }),
  };
}

function viewportVariants(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) throw new Error(msg("Invalid viewport"));
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(msg("Invalid viewport"));
    const variant = item as Record<string, unknown>;
    if (typeof variant.key !== "string" || !variant.key) throw new Error(msg("Invalid viewport"));
    if (!variant.when || typeof variant.when !== "object" || Array.isArray(variant.when)) throw new Error(msg("Invalid viewport"));
    const when = variant.when as Record<string, unknown>;
    const minWidth = requiredWidth(when, "minWidth");
    const maxWidth = requiredWidth(when, "maxWidth");
    if (minWidth === undefined && maxWidth === undefined) throw new Error(msg("Invalid viewport"));
    if (minWidth !== undefined && maxWidth !== undefined && minWidth > maxWidth) throw new Error(msg("Invalid viewport"));
    return {
      key: variant.key,
      ...(typeof variant.label === "string" && variant.label ? { label: variant.label } : {}),
      when: {
        ...(minWidth === undefined ? {} : { minWidth }),
        ...(maxWidth === undefined ? {} : { maxWidth }),
      },
    };
  });
}

export function resolveThemeViewportWidth(definition: ThemeViewportDefinition | undefined, requestedWidth: number) {
  const minWidth = Math.max(THEME_VIEWPORT_MIN_WIDTH, definition?.supported?.minWidth ?? definition?.minWidth ?? THEME_VIEWPORT_MIN_WIDTH);
  const strategy = themeViewportStrategyFact(definition?.strategy ?? "responsive");
  const maxWidth = definition?.supported?.maxWidth ?? (strategy.usesDeclaredMaxWidth ? definition?.maxWidth : undefined);
  const width = strategy.usesFixedWidth ? (definition?.width ?? minWidth) : requestedWidth;
  return Math.min(Math.max(minWidth, width), maxWidth ?? Number.POSITIVE_INFINITY);
}

export function resolveThemeViewportVariant(definition: ThemeViewportDefinition | undefined, requestedWidth: number) {
  if (!definition || !themeViewportStrategyFact(definition.strategy ?? "responsive").readsVariants) return undefined;
  const width = resolveThemeViewportWidth(definition, requestedWidth);
  return definition.variants?.find((variant) => (
    (variant.when.minWidth === undefined || width >= variant.when.minWidth)
    && (variant.when.maxWidth === undefined || width <= variant.when.maxWidth)
  ));
}

function viewportPreviews(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) throw new Error(msg("Invalid viewport"));
  const keys = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(msg("Invalid viewport"));
    const preview = item as Record<string, unknown>;
    if (typeof preview.key !== "string" || !preview.key || keys.has(preview.key)) throw new Error(msg("Invalid viewport"));
    keys.add(preview.key);
    if (typeof preview.label !== "string" || !preview.label.trim()) throw new Error(msg("Invalid viewport"));
    const width = positiveWidth(preview.width);
    const height = positiveWidth(preview.height);
    if (width === undefined || height === undefined || width < THEME_VIEWPORT_MIN_WIDTH) throw new Error(msg("Invalid viewport"));
    const category = themeViewportCategory(preview.category);
    if (preview.category !== undefined && !category) throw new Error(msg("Invalid viewport"));
    return { key: preview.key, label: preview.label.trim(), width, height, ...(category ? { category } : {}) };
  });
}

export function resolveEditorViewportPresets(definition: ThemeViewportDefinition | undefined): EditorViewportPreset[] {
  const previews = definition?.previews ?? defineSiteManifestViewport(definition ?? {}).previews;
  return previews.map((preview) => ({
    key: preview.key,
    label: preview.label,
    width: preview.width,
    height: preview.height,
    category: preview.category ?? themeViewportCategoryAtWidth(preview.width),
  }));
}

export function resolvePreviewFrameGeometry(input: Readonly<{
  availableWidth: number;
  designWidth: number;
  viewportWidth: number;
}>) {
  const availableWidth = input.availableWidth > 0
    ? input.availableWidth
    : input.viewportWidth;
  const visibleWidth = Math.min(
    availableWidth,
    input.viewportWidth,
    input.designWidth,
  );
  return {
    scale: Math.min(1, visibleWidth / input.designWidth),
    visibleWidth,
  };
}

export function resolveEditorViewportOption<TOption extends { key: DiyViewport }>(
  options: readonly TOption[],
  requestedViewport: DiyViewport,
) {
  return options.find((option) => option.key === requestedViewport) ?? options[0];
}

export function isSlotAvailableAtWidth(slot: { availableWhen?: { minWidth?: number; maxWidth?: number } }, width: number) {
  return (slot.availableWhen?.minWidth === undefined || width >= slot.availableWhen.minWidth)
    && (slot.availableWhen?.maxWidth === undefined || width <= slot.availableWhen.maxWidth);
}

export type PreviewEnvironmentInput = {
  viewportId: string;
  viewportCategory: ThemeViewportCategory;
  viewportWidth: number;
  viewportHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  pixelRatio?: number;
};

export function appendPreviewEnvironment(url: URL, input: PreviewEnvironmentInput) {
  url.searchParams.set("viewport", input.viewportId);
  url.searchParams.set("viewportCategory", input.viewportCategory);
  url.searchParams.set("vw", String(input.viewportWidth));
  url.searchParams.set("vh", String(input.viewportHeight));
  url.searchParams.set("cw", String(input.canvasWidth));
  url.searchParams.set("ch", String(input.canvasHeight));
  const browserPixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
  url.searchParams.set("dpr", String(input.pixelRatio ?? browserPixelRatio ?? 1));
}
