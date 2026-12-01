import { t } from "@admin/common/i18n/text.ts";
import { toast } from "sonner";
import type { CmsModule } from "@admin/api/modules/cms-module";
import { msg } from "@admin/common/i18n";

export const SITE_MODULE_MENU_NODE_KEY = "site-module-management";
export const SITE_MODULE_CREATE_ACTION = "cms.site.module.create";
export const SITE_MODULE_UPDATE_ACTION = "cms.site.module.update";
export const SITE_MODULE_DELETE_ACTION = "cms.site.module.delete";
export type SiteModuleRow = CmsModule;

export { sortSiteModules } from "./site-module-order.ts";

const localeSegmentPattern = /^[a-z]{2}-[a-z]{2}$/;
const routeKeySegmentPattern = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;

export function isReservedPublicPath(path: string) {
  if (!path || path === "/") return false;
  const first = (path.split("/").filter(Boolean)[0] ?? "").toLowerCase();
  return first.length < 3 || localeSegmentPattern.test(first);
}

export const normalizeRoutePrefix = (value: string) => {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "/") return "";
  const withLeadingSlash = normalized.startsWith("/")
    ? normalized
    : `/${normalized}`;
  const collapsed = withLeadingSlash.replace(/\/+/g, "/");
  const prefix =
    collapsed.length > 1 && collapsed.endsWith("/")
      ? collapsed.slice(0, -1)
      : collapsed;
  if (prefix === "/") return "";
  if (
    !prefix.startsWith("/") ||
    prefix.endsWith("/") ||
    prefix.includes("?") ||
    prefix.includes("#") ||
    prefix.includes("..") ||
    prefix
      .split("/")
      .filter(Boolean)
      .some((part) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part))
  ) {
    throw new Error(msg("Invalid routePrefix"));
  }
  if (isReservedPublicPath(prefix)) {
    throw new Error(
      msg("Leave the prefix empty, or use a path longer than 3 characters such as /sss. Language codes like /ss and /ss-ss are reserved"),
    );
  }
  if (prefix.length > 255) {
    throw new Error(msg("Route prefix must be 255 characters or fewer"));
  }
  return prefix;
};

export function pageRoutePrefix(value: string) {
  return normalizeRoutePrefix(value.trim());
}

export const normalizeCmsRouteKey = (value: string) => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) throw new Error(msg("Route key is required"));
  const withLeadingSlash = normalized.startsWith("/")
    ? normalized
    : `/${normalized}`;
  const collapsed = withLeadingSlash.replace(/\/+/g, "/");
  const key =
    collapsed.length > 1 && collapsed.endsWith("/")
      ? collapsed.slice(0, -1)
      : collapsed;
  if (key === "/") return "/";
  if (
    !key.startsWith("/") ||
    key.endsWith("/") ||
    key.includes("?") ||
    key.includes("#") ||
    key.includes("..") ||
    key
      .split("/")
      .filter(Boolean)
      .some((part) => !routeKeySegmentPattern.test(part))
  ) {
    throw new Error(msg("Invalid routeKey"));
  }
  return key;
};

export function modulePrefixIsEmpty(routePrefix: string) {
  const trimmed = routePrefix.trim();
  if (!trimmed) return true;
  const rooted = (trimmed.startsWith("/") ? trimmed : `/${trimmed}`).replace(
    /\/+/g,
    "/",
  );
  const prefix =
    rooted.length > 1 && rooted.endsWith("/") ? rooted.slice(0, -1) : rooted;
  return prefix === "/";
}

export function pageRouteKeyError(value: string, routePrefix = "") {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith("/")) return msg("Path must start with /");
  if (!/^\/[A-Za-z0-9/_-]*$/.test(trimmed)) {
    return msg("Use only English letters, numbers, /, -, and _");
  }
  let key: string;
  try {
    key = normalizeCmsRouteKey(trimmed);
  } catch (error) {
    return error instanceof Error && error.message !== "Invalid routeKey"
      ? error.message
      : msg("Use path segments of English letters, numbers, -, and _. Each segment must start and end with a letter or number");
  }
  if (key.length > 255) return msg("Path must be 255 characters or fewer");
  const prefix = routePrefix.trim();
  if (!isReservedPublicPath(joinCmsRoutePath(prefix, key))) return undefined;
  return modulePrefixIsEmpty(prefix)
    ? msg("With an empty module prefix, use a path longer than 3 characters such as /sss. Language codes like /ss and /ss-ss are reserved")
    : msg("The public path is reserved for a language prefix. The first segment must be longer than a language code, for example /sss, and cannot be /ss or /ss-ss");
};

export const joinCmsRoutePath = (routePrefix: string, routeKey: string) => {
  const path = routeKey === "/" ? routePrefix || "/" : `${routePrefix}${routeKey}`;
  const rooted = (path.startsWith("/") ? path : `/${path}`).replace(/\/{2,}/g, "/");
  return rooted.length > 1 && rooted.endsWith("/") ? rooted.slice(0, -1) : rooted;
};

export function pageEntryPublicPath(
  routePrefix: string,
  routeKey: string | null | undefined,
  entryId: string,
) {
  const key = routeKey?.trim() ?? "";
  if (key) {
    try {
      return joinCmsRoutePath(routePrefix, normalizeCmsRouteKey(key));
    } catch {
      const suffix = key.startsWith("/") ? key : `/${key}`;
      return joinCmsRoutePath(routePrefix, suffix);
    }
  }
  if (entryId) return joinCmsRoutePath(routePrefix, `/${entryId}`);
  return joinCmsRoutePath(routePrefix, "/");
}

export function pageRouteFieldDescription(
  prefix: string,
  routeKey: string,
  entryId = "",
) {
  const format = t("Start with /. Use English letters, numbers, /, -, and _. Letters are saved in lowercase.");
  const emptyPrefix = modulePrefixIsEmpty(prefix);
  const locale = emptyPrefix
    ? t("An empty module prefix cannot use a language path such as /ss or /ss-ss. Use a path longer than 3 characters, for example /sss.")
    : "";
  const notes = [format, locale].filter(Boolean).join(" ");
  if (!routeKey.trim()) {
    const path = pageEntryPublicPath(prefix, "", entryId);
    return `${t("Public path {path}. An empty path is saved as the entry id.", { path })} ${notes}`;
  }
  if (pageRouteKeyError(routeKey, prefix)) return notes;
  const path = pageEntryPublicPath(prefix, routeKey, entryId);
  const shownPrefix = emptyPrefix ? "/" : prefix;
  return `${t("Public path {path}. Appended to the module prefix {prefix}.", { path, prefix: shownPrefix })} ${notes}`;
}

export function publishedThemeEditorPath(themeId: string, moduleKey: string, pageId?: string) {
  const params = new URLSearchParams({ moduleKey });
  if (pageId) params.set("pageId", pageId);
  return `/cms/themes/${encodeURIComponent(themeId)}/edit?${params.toString()}`;
}

export function openPublishedThemeEditor(push: (href: string) => void, themeId: string | null | undefined, moduleKey: string, pageId?: string) {
  if (!themeId) {
    toast.error(t("No theme is published yet."));
    return;
  }
  push(publishedThemeEditorPath(themeId, moduleKey, pageId));
}

export function pageEntryTemplate(
  entryTemplate: string | null | undefined,
  moduleDefaultTemplate: string | null | undefined,
) {
  return entryTemplate?.trim() || moduleDefaultTemplate?.trim() || "—";
}

export const toErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? t(error.message) : t(fallback);
