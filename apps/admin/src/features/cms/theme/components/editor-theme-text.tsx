import type { ReactNode } from "react";
import { UiTextProvider } from "@admin/common/i18n";
import { peekThemeManifest } from "../data/settings";
import { useEditorSession } from "../store/editor-session";

export function EditorThemeTexts({ children }: { children: ReactNode }) {
  const ready = useEditorSession((state) => state.phase === "ready");
  const texts = ready ? peekThemeManifest()?.texts ?? [] : [];
  return <UiTextProvider texts={texts}>{children}</UiTextProvider>;
}
