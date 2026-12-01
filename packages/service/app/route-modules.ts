import { defineRouteModule, defineRouteModules } from "../common/route/module.ts";
import { registerTranslationTemplate } from "../common/translation/service.ts";
import { paginationSeoKey } from "../features/cms/service.ts";

registerTranslationTemplate(paginationSeoKey);

export const appRouteModules = defineRouteModules([
  // Common
  defineRouteModule("storage", () => import("../common/storage/route.ts")),
  defineRouteModule("queue", () => import("../common/queue/route.ts")),
  defineRouteModule("schedule", () => import("../common/schedule/route.ts")),
  defineRouteModule("event", () => import("../common/event/route.ts")),
  defineRouteModule("bridge", async () => {
    const { default: bridge } = await import("../common/bridge/route.ts");
    const { requireOpsBridge } = await import("../features/admin/middleware.ts");
    const [rejectUnavailableBridge, verifyBridgeSignature] = bridge.middlewares;
    if (!rejectUnavailableBridge || !verifyBridgeSignature || bridge.middlewares.length !== 2) {
      throw new TypeError("Bridge route must keep the availability check and the signature check separate");
    }
    return defineRouteModule("bridge", {
      middlewares: [rejectUnavailableBridge, requireOpsBridge, verifyBridgeSignature],
      routes: bridge.routes,
    });
  }),
  defineRouteModule("cache", () => import("../common/cache/route.ts")),
  defineRouteModule("config", () => import("../common/config/route.ts")),
  defineRouteModule("email", () => import("../common/email/route.ts")),
  defineRouteModule("enum", () => import("../common/enum/route.ts")),
  defineRouteModule("translation", () => import("../common/translation/route.ts")),
  defineRouteModule("challenge", () => import("../common/challenge/route.ts")),
  defineRouteModule("ai", async () => {
    const { createAIRoutes } = await import("../common/ai/route.ts");
    const { adminAssistantAgent, adminAssistantChatToolKeys, readAdminAssistantGuideOrigin, createAdminAssistantBrowserToolReader, prepareAdminAssistantReference, createAdminAssistantApiCaller } =
      await import("../features/admin/service.ts");
    const { chatSupportAgent, prepareChatTest } = await import("../features/chat/service.ts");
    return createAIRoutes(async (ctx, key) => key === chatSupportAgent
      ? prepareChatTest(await ctx.app.database(), await ctx.app.config())
      : undefined, adminAssistantAgent, adminAssistantChatToolKeys, readAdminAssistantGuideOrigin, createAdminAssistantBrowserToolReader, prepareAdminAssistantReference, createAdminAssistantApiCaller);
  }),
  defineRouteModule("payment", () => import("../common/payment/route.ts")),
  defineRouteModule("identity", async () => {
    const { createIdentityRoutes } = await import("../common/auth/route.ts");
    const { hasGuestSession } = await import("../features/guest/service.ts");
    const { hasMemberSession } = await import("../features/member/service.ts");
    return createIdentityRoutes({ member: hasMemberSession, guest: hasGuestSession });
  }),
  // Features
  defineRouteModule("install", () => import("../features/install/route.ts")),
  defineRouteModule("guest-session", () => import("../features/guest/session/route.ts")),
  defineRouteModule("guest", () => import("../features/guest/admin/route.ts")),
  defineRouteModule("member-session", () => import("../features/member/session/route.ts")),
  defineRouteModule("member", () => import("../features/member/admin/route.ts")),
  defineRouteModule("member-profile", () => import("../features/member/profile/route.ts")),
  defineRouteModule("admin-session", () => import("../features/admin/session/route.ts")),
  defineRouteModule("admin-agent", () => import("../features/admin/agent/route.ts")),
  defineRouteModule("admin-assistant", () => import("../features/admin/assistant/route.ts")),
  defineRouteModule("admin-profile", () => import("../features/admin/profile/route.ts")),
  defineRouteModule("admin", () => import("../features/admin/icon/route.ts")),
  defineRouteModule("analytics", () => import("../features/analytics/route.ts")),
  defineRouteModule("chat", () => import("../features/chat/route.ts")),
  defineRouteModule("comment", () => import("../features/comment/route.ts")),
  defineRouteModule("survey", async () => (await import("../features/survey/route.ts")).surveyPublicRoutes),
  defineRouteModule("survey-definition", async () => (await import("../features/survey/route.ts")).surveyDefinitionRoutes),
  defineRouteModule("survey-settings", async () => (await import("../features/survey/route.ts")).surveySettingsRoutes),
  defineRouteModule("survey-submission", async () => (await import("../features/survey/route.ts")).surveySubmissionRoutes),
  defineRouteModule("survey-submission-file-url", async () => (await import("../features/survey/route.ts")).surveyFileUrlRoutes),
  defineRouteModule("survey-respondent", async () => (await import("../features/survey/route.ts")).surveyRespondentRoutes),
  defineRouteModule("survey-activity", async () => (await import("../features/survey/route.ts")).surveyActivityRoutes),
  // Features: CMS
  defineRouteModule("cms-site", () => import("../features/cms/site/route.ts")),
  defineRouteModule("cms-consent", () => import("../features/cms/consent/route.ts")),
  defineRouteModule("cms-domain", () => import("../features/cms/domain/route.ts")),
  defineRouteModule("cms-redirect", () => import("../features/cms/redirect/route.ts")),
  defineRouteModule("cms-file", () => import("../features/cms/file/route.ts")),
  defineRouteModule("cms-field", () => import("../features/cms/field/route.ts")),
  defineRouteModule("cms-module", () => import("../features/cms/module/route.ts")),
  defineRouteModule("cms-entry", () => import("../features/cms/entry/route.ts")),
  defineRouteModule("cms-seo", () => import("../features/cms/seo/route.ts")),
  defineRouteModule("cms-seo-audit", () => import("../features/cms/seo-audit/route.ts")),
  defineRouteModule("cms-merchant", () => import("../features/cms/merchant/route.ts")),
  defineRouteModule("cms-manifest", () => import("../features/cms/manifest/route.ts")),
  defineRouteModule("cms-injection", () => import("../features/cms/injection/route.ts")),
  defineRouteModule("cms-asset", () => import("../features/cms/asset/route.ts")),
  defineRouteModule("cms-page", () => import("../features/cms/page/route.ts")),
  defineRouteModule("cms-theme", () => import("../features/cms/theme/route.ts")),
  defineRouteModule("cms-sync", () => import("../features/cms/sync/route.ts")),
]);
