import type { ThemeViewportCategory } from "../../contract/viewport.ts";
import type { ThemeDocumentScope } from "../../contract/theme-scope.ts";
import type { LucideIcon } from "lucide-react";

export type DiyViewport = string;

export type DiySlot = string;

export type DiySection = {
  id: string;
  key: string;
  label: string;
  scope: ThemeDocumentScope;
  slot: DiySlot;
  values: Record<string, unknown>;
  settingBinds?: Record<string, string>;
  messages: Record<string, string>;
};

export type ViewportOption = {
  key: DiyViewport;
  category: ThemeViewportCategory;
  label: string;
  icon: LucideIcon;
  width: string;
  designWidth: number;
  viewportWidth: number;
  height: number;
};
