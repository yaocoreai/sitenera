import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  browseAdminStorageCatalog,
  copyAdminStorageEntry,
  readAdminStorageEntry,
  createAdminStorageDirectory,
  createAdminStorageReadUrl,
  createAdminStorageReadUrls,
  deleteAdminStorageDirectory,
  deleteAdminStorageObject,
  issueAdminStorageUploadTicket,
  listAdminStorageMounts,
  readAdminStorageRuntime,
  renameAdminStorageDirectory,
  updateAdminStorageEntry,
} from "./admin.ts";
import {
  abortStorageUpload,
  completeStorageUpload,
  createStorageUpload,
  readStorageContent,
  readStorageSigned,
  readStorageUploadStatus,
  resumeStorageUpload,
  signStorageUpload,
} from "./controller.ts";

export default defineRouteModule("storage", {
  routes: [
    defineRoute("GET admin.storage.runtime-read", { handler: readAdminStorageRuntime }),
    defineRoute("GET admin.storage.catalog-browse", { handler: browseAdminStorageCatalog }),
    defineRoute("GET admin.storage.entry-read", { handler: readAdminStorageEntry }),
    defineRoute("GET admin.storage.mount-list", { handler: listAdminStorageMounts }),
    defineRoute("POST admin.storage.directory-create", { handler: createAdminStorageDirectory }),
    defineRoute("POST admin.storage.directory-rename", { handler: renameAdminStorageDirectory }),
    defineRoute("POST admin.storage.directory-delete", { handler: deleteAdminStorageDirectory }),
    defineRoute("PATCH admin.storage.entry-update", { handler: updateAdminStorageEntry }),
    defineRoute("POST admin.storage.entry-copy", { handler: copyAdminStorageEntry }),
    defineRoute("POST admin.storage.object-delete", { handler: deleteAdminStorageObject }),
    defineRoute("POST admin.storage.read-url-create", { handler: createAdminStorageReadUrl }),
    defineRoute("POST admin.storage.read-urls-create", { handler: createAdminStorageReadUrls }),
    defineRoute("POST admin.storage.upload-ticket-issue", { handler: issueAdminStorageUploadTicket }),
    defineRoute("GET public.storage.content", { handler: readStorageContent }),
    defineRoute("GET public.storage.read", { handler: readStorageSigned }),
    defineRoute("POST public.storage.upload-create", { handler: createStorageUpload }),
    defineRoute("POST public.storage.upload-resume", { handler: resumeStorageUpload }),
    defineRoute("POST public.storage.upload-complete", { handler: completeStorageUpload }),
    defineRoute("GET public.storage.upload-status", { handler: readStorageUploadStatus }),
    defineRoute("POST public.storage.upload-sign", { handler: signStorageUpload }),
    defineRoute("POST public.storage.upload-abort", { handler: abortStorageUpload }),
  ],
});
