import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  browseAssetSource,
  countAssetSources,
  createAssetDirectory,
  createAssetExtension,
  deleteAssetDirectory,
  deleteAssetExtension,
  deleteStorageAsset,
  ensureStorageAsset,
  issueAssetUploadTicket,
  listAssetProviders,
  listAssetSources,
  readAssetExtension,
  resolveEditorAssets,
  updateAssetDirectory,
  updateAssetExtension,
  updateStorageAsset,
} from "./controller.ts";

export default defineRouteModule("cms-asset", {
  routes: [
    defineRoute("GET admin.cms-asset.provider-list", { handler: listAssetProviders }),
    defineRoute("GET admin.cms-asset.source-list", { handler: listAssetSources }),
    defineRoute("GET admin.cms-asset.source-count", { handler: countAssetSources }),
    defineRoute("GET admin.cms-asset.source-browse", { handler: browseAssetSource }),
    defineRoute("POST admin.cms-asset.upload-ticket-issue", { handler: issueAssetUploadTicket }),
    defineRoute("POST admin.cms-asset.storage-ensure", { handler: ensureStorageAsset }),
    defineRoute("PATCH admin.cms-asset.storage-update", { handler: updateStorageAsset }),
    defineRoute("DELETE admin.cms-asset.storage-delete", { handler: deleteStorageAsset }),
    defineRoute("POST admin.cms-asset.directory-create", { handler: createAssetDirectory }),
    defineRoute("PATCH admin.cms-asset.directory-update", { handler: updateAssetDirectory }),
    defineRoute("DELETE admin.cms-asset.directory-delete", { handler: deleteAssetDirectory }),
    defineRoute("POST admin.cms-asset.extension-create", { handler: createAssetExtension }),
    defineRoute("GET admin.cms-asset.extension-read", { handler: readAssetExtension }),
    defineRoute("PATCH admin.cms-asset.extension-update", { handler: updateAssetExtension }),
    defineRoute("DELETE admin.cms-asset.extension-delete", { handler: deleteAssetExtension }),
    defineRoute("POST admin.cms-asset.resolve", { handler: resolveEditorAssets }),
  ],
});
