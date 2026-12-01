import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { cmsVisibilities } from "@service/features/cms/contract/visibility.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { cmsStoredAssetTypes } from "../value/resource-ref.ts";

export const assetValidator = defineValidator((s) => {
  const assetStatus = s.enum(cmsRecordStatuses);
  const assetType = s.enum(cmsStoredAssetTypes);
  const metadata = {
    titleOverride: s.string().max(255).nullable().optional(),
    alt: s.string().max(512).nullable().optional(),
    remark: s.string().max(500).nullable().optional(),
    contentType: s.string().max(255).nullable().optional(),
    width: s.integer().min(1).nullable().optional(),
    height: s.integer().min(1).nullable().optional(),
    durationSeconds: s.integer().min(1).nullable().optional(),
    publishedAt: s.string().max(64).nullable().optional(),
    posterExtensionId: s.string().uuid().nullable().optional(),
    status: assetStatus.optional(),
    directoryIds: s.array(s.string().uuid()).max(100).optional(),
  };
  return {
    sourceList: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      status: s.single(assetStatus).optional(),
    }),
    sourceCount: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
    }),
    browse: s.object({
      sourceId: s.single(s.string().uuid()),
      directoryId: s.single(s.string().uuid()).optional(),
      directory: s.single(s.string().max(2048)).optional(),
      keyword: s.single(s.string().max(255)).optional(),
      includeSubfolders: s.single(s.enum(["true", "false"] as const)).optional(),
      type: s.single(assetType).optional(),
      status: s.single(assetStatus).optional(),
      page: s.single(s.coerce.integer().min(1)).optional(),
      pageSize: s.single(s.coerce.integer().min(1).max(200)).optional(),
    }),
    uploadTicket: s.object({
      sourceId: s.string().uuid(),
      pathPrefix: s.string().max(512),
      deliveryPathPrefix: s.string().max(512).optional(),
      maxFileSize: s.integer().min(1),
      allowedMimeTypes: s.array(s.string().max(255)).max(20).optional(),
      allowedExtensions: s.array(s.string().max(32)).max(20).optional(),
      visibility: s.enum(cmsVisibilities),
    }),
    storageEnsure: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      sourceId: s.string().uuid(),
      storageEntryId: s.string().uuid(),
      sourceStorageEntryId: s.string().uuid().optional(),
    }),
    storageUpdate: s.object({
      assetId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      expectedStorageUpdatedAt: s.string().min(1),
      logicalPath: s.string().min(1).max(2048).optional(),
      deliveryPath: s.string().min(1).max(2048).optional(),
      visibility: s.enum(cmsVisibilities).optional(),
      ...metadata,
    }),
    storageDelete: s.object({
      assetId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      expectedStorageUpdatedAt: s.string().min(1),
      idempotencyKey: s.string().trim().min(8).max(255).optional(),
    }),
    directoryCreate: s.object({
      sourceId: s.string().uuid(),
      name: s.string().trim().min(1).max(255),
      parentId: s.string().uuid().optional(),
      sortOrder: s.integer().optional(),
      copyName: s.boolean().optional(),
    }),
    directoryUpdate: s.object({
      directoryId: s.string().uuid(),
      name: s.string().trim().min(1).max(255).optional(),
      parentId: s.string().uuid().nullable().optional(),
      sortOrder: s.integer().optional(),
      expectedRevision: s.integer().min(1),
    }),
    directoryDelete: s.object({
      directoryId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
    extensionCreate: s.object({
      sourceId: s.string().uuid(),
      resourceId: s.string().min(1).max(2048),
      type: assetType,
      copyTranslationFromExtensionId: s.string().uuid().optional(),
      ...metadata,
    }),
    extensionRead: s.object({ extensionId: s.single(s.string().uuid()) }),
    extensionUpdate: s.object({
      extensionId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      resourceId: s.string().min(1).max(2048).optional(),
      type: assetType.optional(),
      ...metadata,
    }),
    extensionDelete: s.object({
      extensionId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      idempotencyKey: s.string().trim().min(8).max(255).optional(),
    }),
    resolve: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      cmsAssetIds: s.array(s.string().uuid()).max(100).optional(),
      storageIds: s.array(s.string().uuid()).max(100).optional(),
    }),
  };
});
