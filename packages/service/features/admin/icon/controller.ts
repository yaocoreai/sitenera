import type { RequestContext } from "../../../common/route/controller.ts";
import { resolveSiteIcon, resolveSiteName } from "../../cms/service.ts";
import { adminIconValidator } from "./validator.ts";

export async function readAdminIcon(ctx: RequestContext) {
  const query = ctx.parse(adminIconValidator.icon, ctx.query, "query");
  const icon = await resolveSiteIcon(await ctx.app.database(), await ctx.app.storage(), query.color);
  if ("location" in icon) return icon.location.startsWith("/") ? ctx.redirect(302, icon.location) : ctx.redirectExternal(302, icon.location);
  ctx.header("x-content-type-options", "nosniff");
  if (icon.contentType.startsWith("image/svg")) ctx.header("content-security-policy", "default-src 'none'; sandbox");
  if (icon.etag) ctx.header("etag", icon.etag);
  return ctx.file(icon.body, { contentType: icon.contentType, cache: icon.cache });
}

export async function readAdminName(ctx: RequestContext) {
  return ctx.json({ name: await resolveSiteName(await ctx.app.database()) });
}
