import { cmsLinkTargets } from "@service/features/cms/contract/link.ts";
import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const entryValidator = defineValidator((s) => {
  const categoryList = s.object({
    listKey: s.string().trim().min(1).max(64),
    categoryEntryId: s.string().uuid(),
  }).optional();
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const entryStatus = s.enum(cmsRecordStatuses);
  const entryPage = s.object({
    routeKey: s.string().trim().max(255),
    templateKey: s.string().trim().min(1).max(128),
    remark: s.string().trim().max(500).nullable().optional(),
  }).optional();
  return {
    list: s.object({
      moduleId: s.single(s.string().uuid()),
      page,
      pageSize,
      status: s.single(entryStatus).optional(),
      parentEntryId: s.single(s.string().uuid()).optional(),
    }),
    read: s.object({ entryId: s.single(s.string().uuid()) }),
    create: s.object({
      moduleId: s.string().uuid(),
      requestId: s.string().uuid().optional(),
      parentEntryId: s.string().uuid().nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      sortOrder: s.integer().nonnegative().optional(),
      placement: s.enum(["first"]).optional(),
      status: entryStatus.optional(),
      page: entryPage,
    }),
    update: s.object({
      entryId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      parentEntryId: s.string().uuid().nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      sortOrder: s.integer().nonnegative().optional(),
      status: entryStatus.optional(),
      page: entryPage,
    }),
    reorder: s.object({
      moduleId: s.string().uuid(),
      entryId: s.string().uuid(),
      direction: s.enum(["asc", "desc"]),
      afterEntryId: s.string().uuid().optional(),
      beforeEntryId: s.string().uuid().optional(),
      parentEntryId: s.string().uuid().nullable().optional(),
      createdAtDirection: s.enum(["asc", "desc"]).optional(),
      categoryList,
    }),
    copy: s.object({
      entryId: s.string().uuid(),
    }),
    delete: s.object({
      entryId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
    schema: s.object({ moduleId: s.single(s.string().uuid()) }),
    resolve: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      entries: s.array(s.object({
        reference: s.string().trim().min(1).max(128).optional(),
        id: s.string().uuid(),
        target: s.enum(cmsLinkTargets).optional(),
      })).min(1).max(100),
    }),
    query: s.object({
      moduleId: s.string().uuid(),
      locale: s.string().trim().max(35).optional(),
      list: s.string().min(1).max(36).optional(),
      listIds: s.array(s.string().uuid()).min(1).max(100).optional(),
      keyword: s.string().trim().max(200).optional(),
      filters: s.array(s.unknown()).max(10).optional(),
      sort: s.unknown().optional(),
      page: s.integer().min(1).optional(),
      pageSize: s.integer().min(1).max(100).optional(),
      requireActive: s.boolean().optional(),
      requirePage: s.boolean().optional(),
      fieldKeys: s.array(s.string().trim().min(1).max(128)).optional(),
      includeModuleFields: s.boolean().optional(),
      includeHasChildren: s.boolean().optional(),
      plainDocuments: s.boolean().optional(),
      referenceScope: s.enum(["all", "assets"]).optional(),
      includeTotal: s.boolean().optional(),
      parentBranchIds: s.array(s.string().uuid()).min(1).max(64).optional(),
      categoryList,
      categoryBranch: s.object({
        rootEntryId: s.string().uuid().optional(),
        rootEntryIds: s.array(s.string().uuid()).max(64).optional(),
        referenceFieldKey: s.string().trim().min(1).max(128),
      }).optional(),
    }),
  };
});
