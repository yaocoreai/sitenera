import { readAuthClient } from "../../common/auth/client.ts";
import { setAccessCookie, setRefreshCookie } from "../../common/auth/cookie.ts";
import { AuthConflict } from "../../common/auth/errors.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { hasLiveAdminSession, openSkipLoginSession } from "../admin/service.ts";
import {
  CmsConflictError,
  CmsNotFoundError,
  CmsSiteConflictError,
  CmsSiteValidationError,
  CmsValidationError,
  ThemeKeyMissingError,
} from "../cms/service.ts";
import { InstallAlreadyConfigured, InstallValidationError } from "./errors.ts";
import { createInstall, issueInstallSettingTicket, readInstallStatus } from "./service.ts";
import { installValidator } from "./validator.ts";

export async function readInstall(ctx: RequestContext) {
  const status = await readInstallStatus(ctx.app);
  if (!status.skipLogin || !status.installed || await hasLiveAdminSession(ctx.app, ctx.cookie)) {
    return ctx.json(status);
  }
  const issued = await openSkipLoginSession(ctx.app, readAuthClient(ctx));
  if (!issued) return ctx.json(status);
  setAccessCookie(ctx.cookie, issued.accessCookieName, issued.accessToken);
  setRefreshCookie(ctx.cookie, issued.refreshCookieName, issued.refreshToken);
  return ctx.json({
    ...status,
    user: issued.user,
    session: issued.session,
  });
}

export async function createInstallAdmin(ctx: RequestContext) {
  const body = ctx.parse(installValidator.setup, ctx.body ?? {}, "body");
  try {
    return ctx.json(await createInstall(ctx.app, body));
  } catch (error) {
    failInstall(ctx, error);
  }
}

export async function issueInstallSettingTicketRoute(ctx: RequestContext) {
  const body = ctx.parse(installValidator.settingTicket, ctx.body ?? {}, "body");
  try {
    return ctx.json(await issueInstallSettingTicket(ctx.app, body.webOrigin));
  } catch (error) {
    failInstall(ctx, error);
  }
}

function failInstall(ctx: RequestContext, error: unknown): never {
  if (error instanceof InstallAlreadyConfigured) {
    ctx.fail(409, "install_already_configured", "Installation is already configured");
  }
  if (error instanceof InstallValidationError || error instanceof CmsValidationError) {
    ctx.fail(400, "install_invalid", error.message);
  }
  if (error instanceof CmsSiteValidationError) ctx.fail(400, "cms_site_invalid", error.message);
  if (error instanceof CmsSiteConflictError) ctx.fail(409, "cms_site_conflict", error.message);
  if (error instanceof CmsNotFoundError) ctx.fail(404, "install_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "install_conflict", error.message);
  if (error instanceof ThemeKeyMissingError) ctx.fail(503, "theme_key_missing", error.message);
  if (error instanceof AuthConflict) ctx.fail(409, "auth_contact_conflict", "Contact is already used");
  throw error;
}

