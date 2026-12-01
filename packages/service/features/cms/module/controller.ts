import type { RequestContext } from "../../../common/route/controller.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsModuleService } from "./service.ts";
import { moduleValidator } from "./validator.ts";

export async function listModules(ctx: RequestContext) {
  const query = ctx.parse(moduleValidator.list, ctx.query, "query");
  return ctx.json(await run(ctx, (modules) => modules.list(query.siteId, {
    keyword: query.keyword,
    status: query.status,
  })));
}

async function run<T>(ctx: RequestContext, action: (modules: ReturnType<typeof createCmsModuleService>) => Promise<T>) {
  try {
    const [database, cache] = await Promise.all([ctx.app.database(), ctx.app.cache()]);
    return await action(createCmsModuleService(database, { cache }));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_module_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_module_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_module_invalid", error.message);
    throw error;
  }
}
