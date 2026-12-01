import type { PagePayload } from "@platform/theme/payload.ts";
import { seoHead, type PreparedSeoPayload } from "@platform/theme/seo.ts";

export function demoPageSeo(payload: PagePayload): PreparedSeoPayload {
  const head = seoHead(payload);
  const base = new URL(payload.route.baseUrl);
  const icons = head.icons.flatMap(icon => {
    const address = URL.parse(icon.href, base);
    if (address?.origin !== base.origin) return [icon];
    if (address.pathname === "/_/public/cms-site/icon") return [];
    return [{ ...icon, href: address.pathname + address.search + address.hash }];
  });
  return { ...payload, preparedSeoHead: { ...head, icons } };
}
