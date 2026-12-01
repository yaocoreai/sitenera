import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  clearAdminTranslationGroup,
  deleteAdminTranslation,
  retryAdminTranslations,
  listAdminTranslationSources,
  listAdminTranslations,
  readAdminCatalog,
  readAdminTranslation,
  readAdminTranslationProgress,
  readAdminTranslationSource,
  generateAdminTranslation,
  submitAdminScenes,
  translateAdminUi,
  updateAdminTranslation,
} from "./controller.ts";

export default defineRouteModule("translation", {
  routes: [
    defineRoute("GET admin.translation.list", { handler: listAdminTranslations }),
    defineRoute("POST admin.translation.retry", { handler: retryAdminTranslations }),
    defineRoute("GET admin.translation.progress", { handler: readAdminTranslationProgress }),
    defineRoute("GET admin.translation.sources", { handler: listAdminTranslationSources }),
    defineRoute("GET admin.translation.read-source", { handler: readAdminTranslationSource }),
    defineRoute("GET admin.translation.read", { handler: readAdminTranslation }),
    defineRoute("PATCH admin.translation.update", { handler: updateAdminTranslation }),
    defineRoute("POST admin.translation.generate", { handler: generateAdminTranslation }),
    defineRoute("POST admin.translation.ui", { handler: translateAdminUi }),
    defineRoute("POST admin.translation.catalog", { handler: readAdminCatalog }),
    defineRoute("POST admin.translation.scenes", { handler: submitAdminScenes }),
    defineRoute("DELETE admin.translation.delete", { handler: deleteAdminTranslation }),
    defineRoute("DELETE admin.translation.clear-group", { handler: clearAdminTranslationGroup }),
  ],
});
