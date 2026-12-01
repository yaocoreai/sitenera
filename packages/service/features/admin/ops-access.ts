import type { AppContext } from "../../common/app/context.ts";
import {
  createOpsKey,
  opsAccessConfigKey,
  opsAccessView,
  readOpsAccessState,
  type OpsAccessState,
  type OpsAccessView,
} from "../../common/bridge/service.ts";
import { rememberBridgeSigningKey } from "../../common/bridge/service.ts";
import { defineRouteMiddleware } from "../../common/route/middleware.ts";
import { hasAdminAccount } from "./service.ts";

export { opsAccessConfigKey };

export async function readOpsAccess(app: AppContext): Promise<OpsAccessView> {
  return opsAccessView(await loadOpsAccess(app));
}

export async function writeOpsAccess(
  app: AppContext,
  enabled: boolean,
  actor: string,
): Promise<OpsAccessView> {
  const current = await loadOpsAccess(app);
  const next: OpsAccessState = { enabled, ...(current?.key ? { key: current.key } : {}) };
  await saveOpsAccess(app, next, actor);
  return opsAccessView(next);
}

export async function generateOpsAccessKey(
  app: AppContext,
  actor: string,
): Promise<OpsAccessView & { key: string }> {
  const current = await loadOpsAccess(app);
  const key = createOpsKey();
  const next: OpsAccessState = { enabled: current?.enabled === true, key };
  await saveOpsAccess(app, next, actor);
  return { ...opsAccessView(next), key };
}

export async function isOpsBridgeOpen(app: AppContext): Promise<boolean> {
  try {
    const record = await (await app.config()).get(opsAccessConfigKey);
    if (record) return readOpsAccessState(record.value)?.enabled === true;
  } catch (error) {
    if (isMissingRelation(error)) return true;
    throw error;
  }
  try {
    return !(await hasAdminAccount(app));
  } catch (error) {
    if (isMissingRelation(error)) return true;
    throw error;
  }
}

export async function resolveOpsBridgeKey(app: AppContext): Promise<string | undefined> {
  const stored = (await loadOpsAccess(app))?.key;
  if (stored) return stored;
  return app.secrets.opsKey;
}

export const requireOpsBridge = defineRouteMiddleware(async (ctx, next) => {
  if (!(await isOpsBridgeOpen(ctx.app))) {
    return ctx.fail(404, "route_not_found", "Route not found");
  }
  const key = await resolveOpsBridgeKey(ctx.app);
  if (!key) return ctx.fail(404, "route_not_found", "Route not found");
  rememberBridgeSigningKey(ctx, key);
  return next();
});

async function loadOpsAccess(app: AppContext): Promise<OpsAccessState | undefined> {
  try {
    const record = await (await app.config()).get(opsAccessConfigKey);
    if (!record) return undefined;
    return readOpsAccessState(record.value);
  } catch (error) {
    if (isMissingRelation(error)) return undefined;
    throw error;
  }
}

async function saveOpsAccess(app: AppContext, state: OpsAccessState, actor: string) {
  await (await app.config()).set(
    opsAccessConfigKey,
    { value: { enabled: state.enabled, ...(state.key ? { key: state.key } : {}) }, visibility: "private" },
    actor,
  );
}

function isMissingRelation(error: unknown) {
  if (!(error instanceof Error)) return false;
  return (
    /no such table/i.test(error.message) ||
    /relation ["'].+["'] does not exist/i.test(error.message) ||
    /table ["'`].+["'`] doesn't exist/i.test(error.message) ||
    /table .+ doesn't exist/i.test(error.message)
  );
}
