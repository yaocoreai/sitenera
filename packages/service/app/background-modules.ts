import { registerBackgroundCatalog, resetBackgroundCatalog } from "../common/queue/registration.ts";
import {
  defaultQueueDefinition,
  defineBackgroundModule,
  defineBackgroundModules,
  defineQueues,
} from "../common/queue/service.ts";

export const appQueues = defineQueues([defaultQueueDefinition]);

export const appBackgroundModules = defineBackgroundModules([
  defineBackgroundModule("queue", () => import("../common/queue/background.ts")),
  defineBackgroundModule("schedule", () => import("../common/schedule/background.ts")),
  defineBackgroundModule("event", () => import("../common/event/background.ts")),
  defineBackgroundModule("payment", () => import("../common/payment/background.ts")),
  defineBackgroundModule(
    "storage",
    () => import("../common/storage/background.ts"),
  ),
  defineBackgroundModule(
    "analytics",
    () => import("../features/analytics/background.ts"),
  ),
  defineBackgroundModule(
    "chat",
    () => import("../features/chat/background.ts"),
  ),
  defineBackgroundModule(
    "translation",
    () => import("../common/translation/background.ts"),
  ),
  defineBackgroundModule(
    "cms",
    () => import("../features/cms/background.ts"),
  ),
  defineBackgroundModule("cms.page-html", () => import("../features/cms/page/html-jobs.ts").then(module => module.pageHtmlBackground)),
  defineBackgroundModule("cms.site-html", () => import("../features/cms/page/html-jobs.ts").then(module => module.siteHtmlBackground)),
  defineBackgroundModule("cms.homepage-payload", () => import("../features/cms/page/html-jobs.ts").then(module => module.homepagePayloadBackground)),
  defineBackgroundModule(
    "survey",
    () => import("../features/survey/background.ts"),
  ),
]);

resetBackgroundCatalog();
registerBackgroundCatalog({ queues: appQueues, modules: appBackgroundModules });
