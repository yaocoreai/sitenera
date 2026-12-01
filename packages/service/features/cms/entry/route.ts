import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { copyEntry, createEntry, deleteEntry, entryQuery, entrySchema, listEntries, publicEntryQuery, publicEntrySchema, readEntry, reorderEntry, resolveEditorEntries, updateEntry } from "./controller.ts";

export default defineRouteModule("cms-entry", {
  routes: [
    defineRoute("GET admin.cms-entry.list", { handler: listEntries }),
    defineRoute("GET admin.cms-entry.read", { handler: readEntry }),
    defineRoute("POST admin.cms-entry.create", { handler: createEntry }),
    defineRoute("POST admin.cms-entry.copy", { handler: copyEntry }),
    defineRoute("PATCH admin.cms-entry.update", { handler: updateEntry }),
    defineRoute("POST admin.cms-entry.reorder", { handler: reorderEntry }),
    defineRoute("DELETE admin.cms-entry.delete", { handler: deleteEntry }),
    defineRoute("GET admin.cms-entry.schema", { handler: entrySchema }),
    defineRoute("POST admin.cms-entry.query", { handler: entryQuery }),
    defineRoute("GET public.cms-entry.schema", { handler: publicEntrySchema }),
    defineRoute("POST public.cms-entry.query", { handler: publicEntryQuery }),
    defineRoute("POST admin.cms-entry.resolve", { handler: resolveEditorEntries }),
  ],
});
