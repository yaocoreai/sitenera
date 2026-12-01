import { cmsApi } from "@admin/api/modules/cms";
import type { SiteLocaleRouting } from "../../contract/locale-routing.ts";
import { themePreviewAddress } from "../../site/lib/locale-path";
import { msg } from "@admin/common/i18n";

type PreviewSite = Readonly<{
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRouting?: SiteLocaleRouting;
  domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
}>;

type IssuedPreview = Readonly<{ origin: string; ticket: string; expiresAt: string }>;

const tickets = new Map<string, IssuedPreview>();
const pending = new Map<string, Promise<IssuedPreview>>();

export async function createThemePreviewUrl(input: Readonly<{
  siteId: string;
  themeId: string;
  path: string;
  locale?: string;
  site: PreviewSite;
}>) {
  const issued = await themePreviewTicket(input);
  return {
    url: themePreviewAddress(issued, input.path, input.locale, input.site),
    expiresAt: issued.expiresAt,
  };
}

async function themePreviewTicket(input: Readonly<{ siteId: string; themeId: string; path: string; locale?: string }>) {
  const cached = tickets.get(input.themeId);
  if (cached && Date.parse(cached.expiresAt) > Date.now()) return cached;
  const current = pending.get(input.themeId);
  if (current) return current;
  const request = issueThemePreview(input).finally(() => pending.delete(input.themeId));
  pending.set(input.themeId, request);
  return request;
}

async function issueThemePreview(input: Readonly<{ siteId: string; themeId: string; path: string; locale?: string }>) {
  const ticket = await cmsApi.preview.ticket.issue({
    siteId: input.siteId,
    themeId: input.themeId,
    path: input.path,
    ...(input.locale ? { locale: input.locale } : {}),
  });
  if (typeof ticket?.url !== "string" || !ticket.url || typeof ticket.expiresAt !== "string") {
    throw new Error(msg("Preview URL is missing"));
  }
  const issuedUrl = new URL(ticket.url);
  const value = issuedUrl.searchParams.get("ticket");
  if (!value) throw new Error(msg("Preview URL is missing"));
  const issued = { origin: issuedUrl.origin, ticket: value, expiresAt: ticket.expiresAt };
  tickets.set(input.themeId, issued);
  return issued;
}
