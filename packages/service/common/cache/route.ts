import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  clearAdminCache,
  deleteAdminCache,
  deleteAdminCacheBatch,
  listAdminCache,
  readAdminCache,
} from "./controller.ts";

export default defineRouteModule("cache", {
  routes: [
    defineRoute("GET admin.cache.list", { handler: listAdminCache }),
    defineRoute("GET admin.cache.read", { handler: readAdminCache }),
    defineRoute("DELETE admin.cache.delete", { handler: deleteAdminCache }),
    defineRoute("DELETE admin.cache.delete-batch", { handler: deleteAdminCacheBatch }),
    defineRoute("DELETE admin.cache.clear", { handler: clearAdminCache }),
  ],
});
