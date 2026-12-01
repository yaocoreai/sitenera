import type { ErrorPayload } from "./payload.ts";
import { localeHref } from "./refs.ts";
import { siteIconLinks } from "./seo.ts";
import { statusTitle } from "./status-title.ts";
import { withPreviewTicket } from "./preview-ticket.ts";

const statusDefaults: Readonly<Record<string, string>> = {
  "code.default": "Something went wrong",
  "code.400": "Bad request",
  "code.401": "Authentication required",
  "code.403": "Access denied",
  "code.404": "Page not found",
  "code.405": "Method not allowed",
  "code.429": "Too many requests",
  "code.500": "Internal server error",
  "code.502": "Bad gateway",
  "code.503": "Service unavailable",
  "code.504": "Gateway timeout",
};

export function errorPage(payload: ErrorPayload, pageUrl = "") {
  const setting = payload.template?.setting ?? {};
  const messages = payload.template?.messages ?? {};
  const missing = payload.status === 404;
  const homeHref = localeHref(storedText(setting, "homeHref", "/"), payload);
  return {
    status: payload.status,
    showStatus: setting.showStatus !== false,
    title: missing ? storedText(setting, "notFoundTitle", "No page here") : statusTitle(messages, payload.status, statusDefaults),
    detail: missing ? storedText(setting, "notFoundBody", "Back to the home page.") : storedText(setting, "description", "This address has no page."),
    home: storedText(setting, "homeLabel", "Home"),
    homeHref: pageUrl ? withPreviewTicket(homeHref, payload.previewTicket ?? "", pageUrl) : homeHref,
  };
}

export function errorHead(payload: ErrorPayload) {
  return {
    title: errorPage(payload).title,
    robots: "noindex",
    icons: siteIconLinks(payload),
  };
}

function storedText(source: Readonly<Record<string, unknown>>, id: string, fallback: string) {
  const value = source[id];
  return typeof value === "string" ? value : fallback;
}
