import assert from "node:assert/strict";
import { it } from "node:test";
import { ServiceFailure } from "@platform/http/failure.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineRouteMiddlewares, defineRouteScopeMiddlewares } from "@service/common/route/middleware.ts";

it("validates binding syntax through the authenticated HTTP route", async () => {
  const middleware = defineRouteMiddlewares({ "test-admin": async (ctx, next) => {
    ctx.state.auth = { audience: "admin", sessionId: "session", accountId: "admin", expiresAt: "2099-01-01T00:00:00.000Z", user: { id: "admin", account: "admin", name: null, email: null, status: "active" }, variables: {} };
    return next();
  } });
  const app = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: [] } });
  const anonymousApp = { ...app, auth: async () => ({}) } as typeof app;
  const anonymousRuntime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: appMiddlewares, scopes: appScopeMiddlewares }), anonymousApp);
  await assert.rejects(() => anonymousRuntime.call("POST admin.cms-theme.binding-validate", { body: { expression: "{{ site.name }}" } }), /Authentication is required/);
  const runtime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware,
    scopes: defineRouteScopeMiddlewares(middleware, { admin: ["test-admin"] }) }), app);
  const gateway = createServiceGateway(runtime);
  async function validate(expression: string) {
    const response = await gateway(new Request("http://service.example/_/admin/cms-theme/binding-validate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expression }),
    }));
    assert.equal(response.status, 200);
    return (await response.json()).data as { error: string | null };
  }
  assert.deepEqual(await validate("{{ site.fields.title | trim | default: setting.value }}"), { error: null });
  assert.deepEqual(await validate("{{ site.fields.title | required }}"), { error: null });
  assert.match((await validate("{{ site.fields.title | required | missing_filter }}")).error ?? "", /Unknown SEO template filter/);
  assert.match((await validate("invalid")).error ?? "", /one complete template expression/);
});

it("editor ticket checks do not require an administrator session", async () => {
  const app = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: [] } });
  const anonymousApp = { ...app, auth: async () => ({ readAccess: async () => null }) } as typeof app;
  const runtime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: appMiddlewares, scopes: appScopeMiddlewares }), anonymousApp);
  await assert.rejects(
    () => runtime.call("GET public.cms-theme.editor-ticket-verify", { headers: { authorization: "Bearer not-a-session" }, query: {} }),
    (error: unknown) => error instanceof ServiceFailure && error.code === "invalid_input",
  );
  await assert.rejects(
    () => runtime.call("POST public.cms-page.preview-refs", { headers: { authorization: "Bearer not-a-session" }, body: {} }),
    (error: unknown) => error instanceof ServiceFailure && error.code === "invalid_input",
  );
});
