export type ThemeViewportCategory = "mobile" | "tablet" | "desktop";

export function themeViewportCategory(value: unknown): ThemeViewportCategory | undefined {
  return value === "mobile" || value === "tablet" || value === "desktop" ? value : undefined;
}

export const themeViewportBreakpoints = { tablet: 48, desktop: 64 } as const;

export function themeViewportCategoryAtWidth(width: number): ThemeViewportCategory {
  if (width >= themeViewportBreakpoints.desktop * 16) return "desktop";
  return width >= themeViewportBreakpoints.tablet * 16 ? "tablet" : "mobile";
}

export const themeViewportStrategies = ["responsive", "fixed", "bounded", "variants"] as const;
export type ThemeViewportStrategy = (typeof themeViewportStrategies)[number];

const themeViewportStrategyFacts = {
  responsive: { requiresWidth: false, allowsWidth: false, readsVariants: false, usesDeclaredMaxWidth: false, usesFixedWidth: false },
  fixed: { requiresWidth: true, allowsWidth: true, readsVariants: false, usesDeclaredMaxWidth: false, usesFixedWidth: true },
  bounded: { requiresWidth: false, allowsWidth: false, readsVariants: false, usesDeclaredMaxWidth: true, usesFixedWidth: false },
  variants: { requiresWidth: false, allowsWidth: false, readsVariants: true, usesDeclaredMaxWidth: false, usesFixedWidth: false },
} as const satisfies Record<ThemeViewportStrategy, {
  requiresWidth: boolean;
  allowsWidth: boolean;
  readsVariants: boolean;
  usesDeclaredMaxWidth: boolean;
  usesFixedWidth: boolean;
}>;

export function themeViewportStrategy(value: unknown): ThemeViewportStrategy | undefined {
  return typeof value === "string" && (themeViewportStrategies as readonly string[]).includes(value)
    ? value as ThemeViewportStrategy
    : undefined;
}

export function themeViewportStrategyFact(strategy: ThemeViewportStrategy) {
  return themeViewportStrategyFacts[strategy];
}
