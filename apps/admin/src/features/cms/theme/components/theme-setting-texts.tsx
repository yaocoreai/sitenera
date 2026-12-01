import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { ExactUiTextProvider } from "@admin/common/i18n";
import { subscribeThemeManifest, themeManifestTexts } from "../data/settings";

type ThemeSettingLoad = Readonly<{
  status: "loading" | "ready";
  texts: readonly string[];
}>;

const ThemeSettingLoadContext = createContext<ThemeSettingLoad>({ status: "loading", texts: [] });

function useThemeManifestLoad() {
  const texts = useSyncExternalStore(subscribeThemeManifest, themeManifestTexts, themeManifestTexts);
  return useMemo(() => ({ status: "ready" as const, texts }), [texts]);
}

export function useThemeSettingLoad() {
  return useContext(ThemeSettingLoadContext);
}

export function ThemeSettingTextSource({ children }: { children: ReactNode }) {
  const load = useThemeManifestLoad();
  return (
    <ThemeSettingLoadContext.Provider value={load}>
      <ExactUiTextProvider texts={load.texts}>{children}</ExactUiTextProvider>
    </ThemeSettingLoadContext.Provider>
  );
}
