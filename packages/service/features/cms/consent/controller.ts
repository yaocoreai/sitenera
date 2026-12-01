import type { RequestContext } from "../../../common/route/controller.ts";
import { refreshPublishedConsent } from "../page/service.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { CmsSiteValidationError } from "../site/errors.ts";
import { createCmsConsentService } from "./service.ts";
import { consentValidator } from "./validator.ts";

export async function readConsent(ctx: RequestContext) {
  const query = ctx.parse(consentValidator.read, ctx.query, "query");
  const consent = createCmsConsentService(await ctx.app.database(), await ctx.app.config());
  const record = await consent.read(query.siteId);
  if (!record) ctx.fail(404, "cms_consent_not_found", "CMS site not found");
  return ctx.json(record);
}

export async function updateConsent(ctx: RequestContext) {
  const body = ctx.parse(consentValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const consent = createCmsConsentService(database, await ctx.app.config());
  try {
    const record = await consent.update(body.siteId, {
      consent: body.consent,
      ...(body.expectedRevision === undefined ? {} : { expectedRevision: body.expectedRevision }),
    });
    await refreshPublishedConsent(database, await ctx.app.cache(), "site");
    await requestSiteHtmlPublication(ctx.app);
    return ctx.json(record);
  } catch (error) {
    failConsent(ctx, error);
  }
}

function failConsent(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_consent_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_consent_conflict", error.message);
  if (error instanceof CmsSiteValidationError || error instanceof CmsValidationError) {
    ctx.fail(400, "cms_consent_invalid", error.message);
  }
  throw error;
}
