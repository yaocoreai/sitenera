import { optionalRenderTranslation } from "../field/render-translations.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { CmsValidationError } from "../shared.ts";
import { createPublicPageService } from "./service.ts";
import { pageValidator } from "./validator.ts";

export async function getPublicPage(ctx: RequestContext) {
  const query = ctx.parse(pageValidator.get, ctx.query, "query");
  const loadTranslation = () => optionalRenderTranslation(() => ctx.app.translation(), { document: true });
  let translation: ReturnType<typeof loadTranslation> | undefined;
  try {
    const page = createPublicPageService(
      () => ctx.app.database(),
      await ctx.app.cache(),
      () => translation ??= loadTranslation(),
      {
        mode: ctx.app.platform.mode,
        snapshots: true,
        publicFileStorage: () => ctx.app.storage(),
        ...(ctx.app.configuration.archiveHomepageSnapshots ? { homepageSnapshots: "read" as const } : {}),
        themeKey: ctx.app.secrets.themeKey,
        ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
      },
    );
    const geo = await (await ctx.app.geo()).resolve(ctx);
    return ctx.json(await page.get(query, {
      ...(geo.countryCode ? { country: geo.countryCode } : {}),
      ...(geo.regionCode ? { region: geo.regionCode } : {}),
      ...(geo.isEuCountry === true ? { eu: true } : {}),
    }, ctx.signal));
  } catch (error) {
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_page_invalid", error.message);
    throw error;
  }
}

export async function previewDocumentRefs(ctx: RequestContext) {
  const body = ctx.parse(pageValidator.previewRefs, ctx.body, "body");
  try {
    const page = createPublicPageService(
      await ctx.app.database(),
      await ctx.app.cache(),
      await optionalRenderTranslation(() => ctx.app.translation(), { document: true }),
      {
        mode: ctx.app.platform.mode,
        themeKey: ctx.app.secrets.themeKey,
        ...(ctx.app.configuration.publicStorageBase ? { publicStorageBase: ctx.app.configuration.publicStorageBase } : {}),
      },
    );
    return ctx.json(await page.previewRefs(body));
  } catch (error) {
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_page_invalid", error.message);
    throw error;
  }
}
