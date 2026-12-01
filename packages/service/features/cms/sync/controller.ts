import type { RequestContext } from "../../../common/route/controller.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { ThemeKeyMissingError } from "../theme/service.ts";
import { readCurrentThemeSetting } from "./setting.ts";
import { syncCmsTheme } from "./service.ts";
import { syncValidator } from "./validator.ts";

export async function syncTheme(ctx: RequestContext) {
  const body = ctx.parse(syncValidator.sync, ctx.body ?? {}, "body");
  try {
    const theme = await readCurrentThemeSetting({
      cache: await ctx.app.cache(),
      themeKey: ctx.app.secrets.themeKey,
      allowedOrigins: ctx.app.configuration.allowedOrigins,
    });
    return ctx.json(await syncCmsTheme(ctx.app, { siteId: body.siteId, mode: body.mode, theme }));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_sync_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_sync_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_sync_invalid", error.message);
    if (error instanceof ThemeKeyMissingError) ctx.fail(503, "theme_key_missing", error.message);
    throw error;
  }
}
