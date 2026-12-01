import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  deleteMerchantTemplate,
  exportMerchantFeed,
  listMerchantTemplates,
  readMerchantTemplate,
  saveMerchantTemplate,
} from "./controller.ts";

export default defineRouteModule("cms-merchant", {
  routes: [
    defineRoute("GET admin.cms-merchant.list", { handler: listMerchantTemplates }),
    defineRoute("GET admin.cms-merchant.read", { handler: readMerchantTemplate }),
    defineRoute("PATCH admin.cms-merchant.save", { handler: saveMerchantTemplate }),
    defineRoute("DELETE admin.cms-merchant.delete", { handler: deleteMerchantTemplate }),
    defineRoute("GET admin.cms-merchant.export", { handler: exportMerchantFeed }),
  ],
});
