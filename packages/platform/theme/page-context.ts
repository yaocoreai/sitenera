import { cmsPageContext, type CmsPageContext } from "./cms-client.ts";
import { errorPage } from "./error-page.ts";
import type { ErrorPayload, PagePayload } from "./payload.ts";
import { asRecord, entryTitle, siteTitle } from "./refs.ts";

export function documentPageContext(payload: PagePayload | ErrorPayload | undefined): CmsPageContext {
  if (payload?.kind === "page") {
    return cmsPageContext({
      url: payload.route.url,
      path: payload.route.path,
      title:
        entryTitle(payload.module.key, asRecord(payload.entry.fields)) ||
        siteTitle(asRecord(payload.site.fields)) ||
        "",
      locale: payload.locale.code,
      entryId: payload.entry.id,
      moduleKey: payload.module.key,
    });
  }
  if (payload?.kind === "error") {
    return cmsPageContext({
      url: payload.route?.url,
      path: payload.route?.path,
      title: errorPage(payload).title,
      locale: payload.locale?.code,
    });
  }
  return cmsPageContext({});
}
