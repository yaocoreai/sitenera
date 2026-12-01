import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  getEnum,
  listAdminEnumItems,
  listAdminEnums,
  readAdminEnum,
  readAdminEnumOverview,
  updateAdminEnum,
} from "./controller.ts";

export default defineRouteModule("enum", {
  routes: [
    defineRoute("GET public.enum.get", { handler: getEnum }),
    defineRoute("GET admin.enum.list", { handler: listAdminEnums }),
    defineRoute("GET admin.enum.overview", { handler: readAdminEnumOverview }),
    defineRoute("GET admin.enum.read", { handler: readAdminEnum }),
    defineRoute("GET admin.enum.items", { handler: listAdminEnumItems }),
    defineRoute("PATCH admin.enum.update", { handler: updateAdminEnum }),
  ],
});
