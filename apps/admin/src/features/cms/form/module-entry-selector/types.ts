import type {
  CmsEntryField,
  CmsEntryQuery,
  CmsEntryQueryItem,
  CmsEntryQueryResult,
  CmsEntrySchema,
} from "@admin/api/modules/cms-entry";

export type ModuleEntryOptionSchema = CmsEntrySchema;
export type ModuleEntryFieldDescriptor = CmsEntryField;
export type ModuleEntryOptionResult = CmsEntryQueryResult;
export type ModuleEntryOption = CmsEntryQueryItem;
export type ModuleEntryOptionFilter = NonNullable<CmsEntryQuery["filters"]>[number];
export type ModuleEntryOptionOrder = NonNullable<CmsEntryQuery["sort"]>;
