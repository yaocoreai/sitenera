import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  listDefinitions,
  readFixedValues,
  saveFixedValues,
} from "./controller.ts";

export default defineRouteModule("cms-field", {
  routes: [
    defineRoute("GET admin.cms-field.list", { handler: listDefinitions }),
    defineRoute("GET admin.cms-field.read", { handler: readFixedValues }),
    defineRoute("POST admin.cms-field.save", { handler: saveFixedValues }),
  ],
});
