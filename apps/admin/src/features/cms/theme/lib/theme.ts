import { t } from "@admin/common/i18n";
import type { CmsSite } from "@admin/api/modules/cms-site";

export const THEME_MENU_NODE_KEY = "theme-management";
export const THEME_COPY_ACTION = "cms.site.theme.create";
export const THEME_EDIT_ACTION = "cms.site.theme.update";
export const THEME_PREVIEW_ACTION = "cms.site.theme.preview";

export type ThemeRow =
  any;
export type SiteRow = CmsSite;

export const toErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? t(error.message) : t(fallback);
