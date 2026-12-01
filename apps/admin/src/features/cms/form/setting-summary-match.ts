import { stripMarkdownAssetTokens } from "@admin/common/editor/markdown/assets";
import { t } from "@admin/common/i18n";
import type { FormObjectValue } from "@admin/common/form/types";

import { settingConditionMatchesValue } from "../contract/setting-condition.ts";
import { cmsAssetKindForValueType, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName } from "../contract/value-resource.ts";
import type { CmsResourceName } from "../contract/resource-name.ts";
import type { CmsAssetType } from "../contract/asset-type.ts";
import type { CmsBranchValueType, CmsValueWalk } from "../contract/value-walk.ts";
import { cmsSettingTypes, type CmsSettingType, type SettingField } from "../theme/data/settings";
import {
  coerceCmsEditorLink,
  coerceCmsEditorLinkValue,
  extractRichTextPlainText,
  isCmsModuleRef,
  cmsStoredLinkRole,
  moduleKeyFromReference,
} from "./editor-document";
import { formatPriceAmount, readPriceAmount } from "./price";
import { resolveTableColumns } from "./table-columns";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "../contract/translation-projection.ts";
import { isCmsTableRow } from "../contract/table-value.ts";

const preferredTitleIds = ["title", "name", "label"];
const preferredImageIds = ["image", "logo", "icon", "thumbnail", "cover"];
const preferredFileIds = [...preferredImageIds, "avatar", "banner", "poster", "photo", "picture"];
type SummaryMedia = CmsAssetType | "none";
type SummaryReference = "link" | "module" | "none";
type SummaryNest = CmsValueWalk;
type SummaryStructure = SummaryNest | "paragraph" | "table";

const summaryMediaUse = {
  image: "card",
  file: "card",
  video: "card",
  audio: "count",
  none: "skip",
} satisfies Record<SummaryMedia, "card" | "count" | "skip">;

const cardMediaBucket = {
  image: "image",
  file: "file",
  video: "video",
  audio: "skip",
  none: "skip",
} satisfies Record<SummaryMedia, "image" | "file" | "video" | "skip">;

function summaryRole<T>(roles: Record<CmsSettingType, T>, type: string | undefined, fallback: T): T {
  return type && (cmsSettingTypes as readonly string[]).includes(type) ? roles[type as CmsSettingType] : fallback;
}

const summaryMedia = Object.fromEntries(cmsSettingTypes.map((type) => {
  if (type === "paragraph") return [type, "none"];
  const shape = cmsValueTypeShape(type);
  return [type, shape.resource === "asset" ? cmsAssetKindForValueType(type) : "none"];
})) as Record<CmsSettingType, SummaryMedia>;

const summaryReferenceByResource = {
  module: "module",
  asset: "none",
} satisfies Record<CmsResourceName, SummaryReference>;

const summaryReference = Object.fromEntries(cmsSettingTypes.map((type) => {
  if (type === "paragraph") return [type, "none"];
  const shape = cmsValueTypeShape(type);
  if (shape.resource) return [type, summaryReferenceByResource[shape.resource]];
  return [type, isCmsLinkValueType(type) ? "link" : "none"];
})) as Record<CmsSettingType, SummaryReference>;

const summaryNest = Object.fromEntries(
  cmsSettingTypes.map((type) => [type, type === "paragraph" ? "none" : cmsValueTypeShape(type).walk]),
) as Record<CmsSettingType, SummaryNest>;

const summaryStructure = {
  ...summaryNest,
  paragraph: "paragraph",
  table: "table",
} satisfies Record<CmsSettingType, SummaryStructure>;

const nestedSummaryStructure = {
  object: true,
  array: true,
  tree: true,
  none: false,
  paragraph: false,
  table: false,
} satisfies Record<SummaryStructure, boolean>;

const collectionReaders = {
  array: (field: SettingField, raw: unknown) => ({ fields: field.items?.fields, items: objectList(raw) }),
  tree: (field: SettingField, raw: unknown) => ({ fields: field.fields, items: treeNodes(raw) }),
  object: () => undefined,
  none: () => undefined,
  paragraph: () => undefined,
  table: () => undefined,
} satisfies Record<SummaryStructure, (field: SettingField, raw: unknown) => { fields: readonly SettingField[] | undefined; items: readonly FormObjectValue[] } | undefined>;

type NestedLeadResult = CmsSettingSummaryMatch | undefined | "continue";

const nestedLeads = {
  object(field: SettingField, raw: unknown, depth: number): NestedLeadResult {
    if (!field.fields) return "continue";
    const record = asRecord(raw);
    return record ? matchAt(field.fields, record, depth) : undefined;
  },
  array(field: SettingField, raw: unknown, depth: number): NestedLeadResult {
    const read = collectionReaders.array(field, raw);
    if (!read?.fields) return "continue";
    return leadCollectionMatch(read.fields, read.items, depth);
  },
  tree(field: SettingField, raw: unknown, depth: number): NestedLeadResult {
    const read = collectionReaders.tree(field, raw);
    if (!read?.fields) return "continue";
    return leadCollectionMatch(read.fields, read.items, depth);
  },
  none: (): NestedLeadResult => "continue",
  paragraph: (): NestedLeadResult => "continue",
  table: (): NestedLeadResult => "continue",
} satisfies Record<SummaryStructure, (field: SettingField, raw: unknown, depth: number) => NestedLeadResult>;

const nestedDetailExpanders = {
  object: (field: SettingField, raw: unknown, depth: number) => expandObjectDetails(field, raw, depth),
  array: (field: SettingField, raw: unknown, depth: number) => expandCollectionDetails(field, raw, depth),
  tree: (field: SettingField, raw: unknown, depth: number) => expandCollectionDetails(field, raw, depth),
  none: () => undefined,
  paragraph: () => undefined,
  table: () => undefined,
} satisfies Record<SummaryStructure, (field: SettingField, raw: unknown, depth: number) => { details: CmsSettingSummaryDetail[]; more: number } | undefined>;

const nestedTexts = {
  array(field: SettingField, raw: unknown, depth: number) {
    if (field.items?.fields) return collectionText(field.items.fields, objectList(raw), depth);
    if (isCountedListType(field.itemValue?.type)) {
      const count = listedAssetIds(raw).length;
      return count ? String(count) : undefined;
    }
    return primitiveListText(raw, field.itemValue);
  },
  tree(field: SettingField, raw: unknown, depth: number) {
    return field.fields ? collectionText(field.fields, treeNodes(raw), depth) : undefined;
  },
  object: () => undefined,
  none: () => undefined,
  paragraph: () => undefined,
  table: () => undefined,
} satisfies Record<SummaryStructure, (field: SettingField, raw: unknown, depth: number) => string | undefined>;

const moduleImageListReaders = {
  module(flat: unknown, refs: Array<{ reference: string; id: string }>) {
    refs.push(...moduleRefsFromValue(flat));
  },
  link(flat: unknown, refs: Array<{ reference: string; id: string }>) {
    refs.push(...moduleRefsFromLinks(flat));
  },
  none() {},
} satisfies Record<SummaryReference, (flat: unknown, refs: Array<{ reference: string; id: string }>) => void>;

const moduleImageWalks = {
  object(field: SettingField, raw: unknown, depth: number, refs: Array<{ reference: string; id: string }>) {
    if (!field.fields) return false;
    const record = asRecord(raw);
    if (record) refs.push(...collectModuleImageRefs(field.fields, record, depth + 1));
    return true;
  },
  array(field: SettingField, raw: unknown, depth: number, refs: Array<{ reference: string; id: string }>) {
    const read = collectionReaders.array(field, raw);
    if (read?.fields) {
      for (const item of read.items) refs.push(...collectModuleImageRefs(read.fields, item, depth + 1));
      return true;
    }
    const flat = flattenStoredList(raw);
    const itemReference = summaryRole(summaryReference, field.itemValue?.type, "none");
    moduleImageListReaders[itemReference](flat, refs);
    return true;
  },
  tree(field: SettingField, raw: unknown, depth: number, refs: Array<{ reference: string; id: string }>) {
    const read = collectionReaders.tree(field, raw);
    if (!read?.fields) return false;
    for (const item of read.items) refs.push(...collectModuleImageRefs(read.fields, item, depth + 1));
    return true;
  },
  none: () => false,
  paragraph: () => false,
  table: () => false,
} satisfies Record<SummaryStructure, (field: SettingField, raw: unknown, depth: number, refs: Array<{ reference: string; id: string }>) => boolean>;

const summaryDepthLimit = 8;

export type CmsSettingSummaryDetail =
  | { kind: "text"; key: string; label: string; text: string; copy?: boolean }
  | { kind: Exclude<SummaryReference, "none">; key: string; label: string; value: unknown };

export type CmsSettingSummaryMatch = {
  title?: string;
  imageId?: string;
  imageCount?: number;
  /** Schema fields not already shown as the title, image, or parsed description. Excludes `id`. */
  moreFields: number;
  details: CmsSettingSummaryDetail[];
};

export function matchCmsSettingSummary(
  fields: readonly SettingField[],
  value: FormObjectValue,
): CmsSettingSummaryMatch {
  return matchAt(fields, value, 0);
}

export type StructuredColumnLead = {
  title: string;
  description?: string;
  imageId?: string;
  extra: number;
  record?: FormObjectValue;
};

const structuredColumnLeads = {
  object(value, fields) {
    const record = asRecord(value);
    if (!record || Object.keys(record).length === 0) return undefined;
    return { ...cardOf(record, fields), extra: 0, record };
  },
  array(value, fields) {
    const items = Array.isArray(value) ? value : [];
    const records = objectList(items);
    if (records[0]) return { ...cardOf(records[0], fields), extra: Math.max(0, records.length - 1), record: records[0] };
    const primitive = items.find((item) => primitiveLead(item));
    if (!primitive) return items.length ? { title: "Set", extra: Math.max(0, items.length - 1) } : undefined;
    return { title: primitiveLead(primitive)!, extra: Math.max(0, items.length - 1) };
  },
  tree(value, fields) {
    const roots = objectList(value);
    if (!roots[0]) return undefined;
    return { ...cardOf(roots[0], fields), extra: Math.max(0, treeNodes(value).length - 1), record: roots[0] };
  },
} satisfies Record<CmsBranchValueType, (value: unknown, fields?: readonly SettingField[]) => StructuredColumnLead | undefined>;

export function structuredColumnLead(
  type: CmsBranchValueType,
  value: unknown,
  fields?: readonly SettingField[],
): StructuredColumnLead | undefined {
  return structuredColumnLeads[type](value, fields);
}

const columnDetailText = {
  text: (detail: CmsSettingSummaryDetail) => detail.kind === "text" ? `${detail.label}: ${detail.text}` : undefined,
  link: () => undefined,
  module: () => undefined,
} satisfies Record<CmsSettingSummaryDetail["kind"], (detail: CmsSettingSummaryDetail) => string | undefined>;

function cardOf(record: FormObjectValue, fields?: readonly SettingField[]): Omit<StructuredColumnLead, "extra"> {
  if (fields?.length) {
    const match = matchCmsSettingSummary(fields, record);
    const parts: string[] = [];
    if (match.moreFields > 0) parts.push(t("{count} more fields", { count: match.moreFields }));
    for (const detail of match.details) {
      const text = columnDetailText[detail.kind](detail);
      if (text) parts.push(text);
    }
    return {
      title: match.title || inferStructuredCard(record).title,
      ...(parts.length ? { description: parts.join(" · ") } : {}),
      ...(match.imageId ? { imageId: match.imageId } : {}),
    };
  }
  return inferStructuredCard(record);
}

function inferStructuredCard(record: FormObjectValue): Omit<StructuredColumnLead, "extra"> {
  const titleKey = preferredTitleIds.find((key) => readText(record[key]));
  const title = (titleKey ? readText(record[titleKey]) : undefined) ?? firstRecordText(record);
  const description = Object.entries(record)
    .filter(([key, item]) => key !== titleKey && key !== "id" && key !== "children" && primitiveLead(item))
    .slice(0, 3)
    .map(([key, item]) => `${key}: ${primitiveLead(item)}`)
    .join(" · ");
  return {
    title: title ?? t("Set"),
    ...(description ? { description } : {}),
  };
}

function firstRecordText(record: FormObjectValue) {
  for (const [key, item] of Object.entries(record)) {
    if (key === "id" || key === "children") continue;
    const text = readText(item);
    if (text) return text;
  }
  return undefined;
}

function primitiveLead(value: unknown) {
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return readText(value);
}

/** Module entries whose presentation image can fill the card when no asset field does. */
export function summaryModuleImageRefs(
  fields: readonly SettingField[],
  value: FormObjectValue,
): Array<{ reference: string; id: string }> {
  return collectModuleImageRefs(fields, value, 0);
}

function matchAt(
  fields: readonly SettingField[],
  value: FormObjectValue,
  depth: number,
): CmsSettingSummaryMatch {
  const activeFields = fields.filter((field) => summaryStructure[field.type] !== "paragraph" && fieldIsVisible(field, value));
  const titled = directTitle(activeFields, value);
  let title = titled?.text;
  let titleField = titled?.field;
  const foundImage = directImage(activeFields, value);
  let imageId = foundImage?.id;
  let imageCount: number | undefined;
  let imageField = foundImage?.field;
  const folded = new Set<SettingField>();
  const foldedDetails: CmsSettingSummaryDetail[] = [];
  const foldedCount = { more: 0 };
  if (depth < summaryDepthLimit && (!title || !imageId)) {
    for (const field of activeFields) {
      if (title && imageId) break;
      const nested = nestedLead(field, value[field.id], depth + 1);
      if (!nested) continue;
      if (!title && nested.title) {
        title = withCollectionCount(field, value[field.id], nested.title);
        titleField = field;
        if (isNestedSummary(field)) foldObjectSummary(field, nested, folded, foldedDetails, foldedCount, false);
      }
      if (!imageId && nested.imageId) {
        imageId = nested.imageId;
        imageCount = nested.imageCount;
        imageField = field;
        if (isNestedSummary(field) && !folded.has(field)) {
          const countedTitle = nested.title ? withCollectionCount(field, value[field.id], nested.title) : undefined;
          foldObjectSummary(
            field,
            countedTitle ? { ...nested, title: countedTitle } : nested,
            folded,
            foldedDetails,
            foldedCount,
            true,
          );
        }
      }
    }
  }
  const details: CmsSettingSummaryDetail[] = [];
  for (const detail of foldedDetails) {
    if (details.length >= 3) break;
    details.push(detail);
  }
  let droppedFolded = foldedDetails.length - details.length;
  const covered = new Set<SettingField>(folded);
  for (const field of activeFields) {
    if (field === titleField || covered.has(field) || field.id === "id") continue;
    const expanded = expandNestedDetails(field, value[field.id], depth);
    if (expanded) {
      covered.add(field);
      foldedCount.more += expanded.more;
      for (const detail of expanded.details) {
        if (details.length >= 3) {
          droppedFolded += 1;
          continue;
        }
        details.push(detail);
      }
      continue;
    }
    if (details.length >= 3) continue;
    const detail = detailFor(field, value[field.id], depth, value);
    if (detail) details.push(detail);
  }
  const shown = new Set<SettingField>(covered);
  if (titleField) shown.add(titleField);
  if (imageField) shown.add(imageField);
  for (const detail of details) {
    const field = activeFields.find((item) => item.id === detail.key);
    if (field) shown.add(field);
  }
  const moreFields = foldedCount.more + droppedFolded + activeFields.filter((field) => field.id !== "id" && !shown.has(field)).length;
  return {
    ...(title ? { title } : {}),
    ...(imageId ? { imageId } : {}),
    ...(imageCount && imageCount > 1 ? { imageCount } : {}),
    moreFields,
    details,
  };
}

function directTitle(fields: readonly SettingField[], value: FormObjectValue) {
  const ready = fields.flatMap((field) => {
    const text = plainFieldText(field, value[field.id]);
    return text ? [{ field, text }] : [];
  });
  return preferredTitleIds.flatMap((id) => ready.filter((item) => item.field.id.toLowerCase() === id))[0] ?? ready[0];
}

type SummaryTextReader = (field: SettingField, value: unknown) => string | undefined;

const absentSummaryText: SummaryTextReader = () => undefined;

type SummaryTextScalar<Extra extends CmsSettingType> = Exclude<CmsSettingType, Extra | CmsBranchValueType | CmsJsonValueType | CmsLinkValueTypeName>;

function withSummaryText<Extra extends CmsSettingType>(
  scalars: Record<SummaryTextScalar<Extra>, SummaryTextReader>,
  extra: (type: CmsSettingType) => SummaryTextReader | undefined,
) {
  const record = {} as Record<CmsSettingType, SummaryTextReader>;
  for (const type of cmsSettingTypes) {
    const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
    const grouped = Boolean(shape && shape.walk !== "none")
      || (type !== "paragraph" && (isCmsValueProjection(type, "json") || isCmsLinkValueType(type)));
    record[type] = grouped
      ? absentSummaryText
      : extra(type) ?? scalars[type as SummaryTextScalar<Extra>];
  }
  return record;
}

const readPlainTitle: SummaryTextReader = (_field, raw) => readText(raw);
const summaryTitles = withSummaryText<CmsStringValueType>({
  html: (_field: SettingField, raw: unknown) => htmlText(raw),
  markdown: (_field: SettingField, raw: unknown) => markdownText(raw),
  rich: (_field: SettingField, raw: unknown) => readText(extractRichTextPlainText(raw)),
  code: absentSummaryText,
  number: absentSummaryText,
  slider: absentSummaryText,
  point: absentSummaryText,
  points: absentSummaryText,
  switch: absentSummaryText,
  select: absentSummaryText,
  color: absentSummaryText,
  date: absentSummaryText,
  time: absentSummaryText,
  datetime: absentSummaryText,
  price: absentSummaryText,
  file: absentSummaryText,
  files: absentSummaryText,
  image: absentSummaryText,
  images: absentSummaryText,
  audio: absentSummaryText,
  audios: absentSummaryText,
  video: absentSummaryText,
  videos: absentSummaryText,
  module: absentSummaryText,
  modules: absentSummaryText,
  paragraph: absentSummaryText,
}, (type) => isCmsValueProjection(type, "string") ? readPlainTitle : undefined);

export function summarySourceSelector(id: string) {
  const key = id.split("/").at(-1) ?? id;
  return key === "re" || /Re\d*$/.test(key);
}

function plainFieldText(field: SettingField, raw: unknown) {
  if (field.id === "id" || summarySourceSelector(field.id)) return undefined;
  return summaryTitles[field.type](field, raw);
}

function directImage(fields: readonly SettingField[], value: FormObjectValue) {
  const images: Array<{ field: SettingField; id: string }> = [];
  const files: Array<{ field: SettingField; id: string }> = [];
  const videos: Array<{ field: SettingField; id: string }> = [];
  for (const field of fields) {
    const id = readFirstAssetId(value[field.id]);
    if (!id) continue;
    const entry = { field, id };
    const media = summaryMedia[field.type];
    if (summaryMediaUse[media] !== "card") continue;
    const bucket = cardMediaBucket[media];
    if (bucket === "skip") continue;
    ({ image: images, file: files, video: videos })[bucket].push(entry);
  }
  const preferred = preferredImageIds.flatMap((id) => [...images, ...files].filter((item) => item.field.id.toLowerCase() === id))[0];
  const namedFile = preferredFileIds.flatMap((id) => files.filter((item) => item.field.id.toLowerCase() === id))[0];
  return preferred ?? images[0] ?? namedFile ?? files[0] ?? videos[0];
}

function nestedLead(field: SettingField, raw: unknown, depth: number): CmsSettingSummaryMatch | undefined {
  if (depth > summaryDepthLimit) return undefined;
  const lead = nestedLeads[summaryStructure[field.type]](field, raw, depth);
  if (lead !== "continue") return lead;
  const scalarAssets = scalarAssetList(field, raw);
  if (scalarAssets) return scalarAssets;
  const media = summaryMedia[field.type];
  if (summaryMediaUse[media] === "card") {
    const imageId = readFirstAssetId(raw);
    return imageId ? { imageId, moreFields: 0, details: [] } : undefined;
  }
  return undefined;
}

function detailFor(field: SettingField, raw: unknown, depth: number, parent: FormObjectValue): CmsSettingSummaryDetail | undefined {
  const scalarReference = scalarReferenceDetail(field, raw);
  if (scalarReference) return scalarReference;
  const reference = referenceDetail(summaryReference[field.type], raw);
  if (reference) return { kind: reference, key: field.id, label: field.label, value: raw };
  const nested = nestedDetailText(field, raw, depth);
  if (nested) return { kind: "text", key: field.id, label: field.label, text: nested };
  const assetCount = assetCountDetail(field, raw);
  if (assetCount) return assetCount;
  const tableRows = tableRowDetail(field, raw, parent);
  if (tableRows) return tableRows;
  const option = optionLabel(field, raw);
  if (option) return { kind: "text", key: field.id, label: field.label, text: option, copy: true };
  if (typeof raw === "boolean") {
    return { kind: "text", key: field.id, label: field.label, text: raw ? "Yes" : "No", copy: true };
  }
  const formatted = formatSummaryValue(field, raw);
  return formatted ? { kind: "text", key: field.id, label: field.label, text: formatted } : undefined;
}

function foldObjectSummary(
  field: SettingField,
  nested: CmsSettingSummaryMatch,
  folded: Set<SettingField>,
  foldedDetails: CmsSettingSummaryDetail[],
  foldedCount: { more: number },
  includeTitle: boolean,
) {
  folded.add(field);
  foldedCount.more += nested.moreFields;
  if (includeTitle && nested.title) {
    foldedDetails.push({ kind: "text", key: `${field.id}/__title__`, label: field.label, text: nested.title });
  }
  for (const detail of nested.details) {
    foldedDetails.push({ ...detail, key: `${field.id}/${detail.key}` });
  }
}

function isNestedSummary(field: SettingField) {
  return nestedSummaryStructure[summaryStructure[field.type]];
}

function expandNestedDetails(field: SettingField, raw: unknown, depth: number) {
  return nestedDetailExpanders[summaryStructure[field.type]](field, raw, depth);
}

function expandCollectionDetails(field: SettingField, raw: unknown, depth: number) {
  const read = collectionReaders[summaryStructure[field.type]](field, raw);
  if (!read?.fields) return undefined;
  const { fields: itemFields, items } = read;
  const lead = leadCollection(itemFields, items, depth + 1);
  if (!lead) return undefined;
  const text = lead.title ? (lead.count > 1 ? `${lead.title} (+${lead.count - 1})` : lead.title) : String(lead.count);
  const details: CmsSettingSummaryDetail[] = [
    { kind: "text", key: `${field.id}/__title__`, label: field.label, text },
  ];
  for (const detail of lead.details) details.push({ ...detail, key: `${field.id}/${detail.key}` });
  return { details, more: lead.moreFields + (lead.imageId ? 1 : 0) };
}

function expandObjectDetails(field: SettingField, raw: unknown, depth: number) {
  if (!field.fields) return undefined;
  const record = asRecord(raw);
  if (!record) return undefined;
  const match = matchAt(field.fields, record, depth + 1);
  const details: CmsSettingSummaryDetail[] = [];
  if (match.title) details.push({ kind: "text", key: `${field.id}/__title__`, label: field.label, text: match.title });
  for (const detail of match.details) details.push({ ...detail, key: `${field.id}/${detail.key}` });
  const hiddenImage = match.imageId ? 1 : 0;
  if (!details.length && match.moreFields + hiddenImage === 0) return undefined;
  return { details, more: match.moreFields + hiddenImage };
}

function nestedDetailText(field: SettingField, raw: unknown, depth: number) {
  return nestedTexts[summaryStructure[field.type]](field, raw, depth);
}

function withCollectionCount(field: SettingField, raw: unknown, title: string) {
  const read = collectionReaders[summaryStructure[field.type]](field, raw);
  if (!read?.fields) return title;
  return read.items.length > 1 ? `${title} (+${read.items.length - 1})` : title;
}

function collectionText(fields: readonly SettingField[], items: readonly FormObjectValue[], depth: number) {
  const lead = leadCollection(fields, items, depth + 1);
  if (!lead) return undefined;
  if (lead.title && lead.count > 1) return `${lead.title} (+${lead.count - 1})`;
  return lead.title ?? String(lead.count);
}

function leadCollection(fields: readonly SettingField[], items: readonly FormObjectValue[], depth: number) {
  if (!items.length) return undefined;
  const matches = items.map((item) => matchAt(fields, item, depth));
  const titled = matches.find((match) => match.title);
  const pictured = matches.find((match) => match.imageId);
  const source = titled ?? pictured ?? matches[0]!;
  const imageId = pictured?.imageId;
  return {
    title: titled?.title,
    imageId,
    count: items.length,
    moreFields: source.moreFields + (source.imageId && source.imageId !== imageId ? 1 : 0),
    details: source.details,
  };
}

function leadCollectionMatch(fields: readonly SettingField[], items: readonly FormObjectValue[], depth: number): CmsSettingSummaryMatch | undefined {
  const lead = leadCollection(fields, items, depth);
  if (!lead) return undefined;
  return {
    ...(lead.title ? { title: lead.title } : {}),
    ...(lead.imageId ? { imageId: lead.imageId } : {}),
    ...(lead.imageId && !lead.title && lead.count > 1 ? { imageCount: lead.count } : {}),
    moreFields: lead.moreFields,
    details: lead.details,
  };
}

const summaryBeforeText = withSummaryText<CmsDocumentValueType>({
  price: (field: SettingField, value: unknown) => {
    void field;
    const amount = readPriceAmount(value);
    return amount === undefined ? undefined : formatPriceAmount(amount);
  },
  datetime: (_field: SettingField, value: unknown) => typeof value === "string" ? value.trim().replace("T", " ").replace(/Z$/, "") || undefined : undefined,
  text: absentSummaryText,
  textarea: absentSummaryText,
  code: absentSummaryText,
  number: absentSummaryText,
  slider: absentSummaryText,
  point: absentSummaryText,
  points: absentSummaryText,
  switch: absentSummaryText,
  select: absentSummaryText,
  color: absentSummaryText,
  date: absentSummaryText,
  time: absentSummaryText,
  file: absentSummaryText,
  files: absentSummaryText,
  image: absentSummaryText,
  images: absentSummaryText,
  audio: absentSummaryText,
  audios: absentSummaryText,
  video: absentSummaryText,
  videos: absentSummaryText,
  module: absentSummaryText,
  modules: absentSummaryText,
  paragraph: absentSummaryText,
}, (type) => isCmsDocumentValueType(type) ? absentSummaryText : undefined);

const summaryAfterText = withSummaryText<never>({
  rich: (_field: SettingField, value: unknown) => readText(extractRichTextPlainText(value)),
  html: (_field: SettingField, value: unknown) => htmlText(value),
  markdown: (_field: SettingField, value: unknown) => markdownText(value),
  code: (_field: SettingField, value: unknown) => {
    const content = value && typeof value === "object" && !Array.isArray(value) && typeof (value as { content?: unknown }).content === "string"
      ? (value as { content: string }).content
      : "";
    return readText(content);
  },
  text: absentSummaryText,
  textarea: absentSummaryText,
  number: absentSummaryText,
  slider: absentSummaryText,
  point: absentSummaryText,
  points: absentSummaryText,
  switch: absentSummaryText,
  select: absentSummaryText,
  color: absentSummaryText,
  date: absentSummaryText,
  time: absentSummaryText,
  datetime: absentSummaryText,
  price: absentSummaryText,
  file: absentSummaryText,
  files: absentSummaryText,
  image: absentSummaryText,
  images: absentSummaryText,
  audio: absentSummaryText,
  audios: absentSummaryText,
  video: absentSummaryText,
  videos: absentSummaryText,
  module: absentSummaryText,
  modules: absentSummaryText,
  paragraph: absentSummaryText,
}, () => undefined);

function formatSummaryValue(field: SettingField, value: unknown) {
  const option = optionLabel(field, value);
  if (option) return option;
  const early = summaryBeforeText[field.type](field, value);
  if (early) return early;
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return summaryAfterText[field.type](field, value);
}

function optionLabel(field: SettingField, value: unknown) {
  if (!Array.isArray(field.options) || value == null) return undefined;
  return field.options.find((candidate) => candidate.value === value || String(candidate.value) === String(value))?.label;
}

function primitiveListText(value: unknown, itemField?: SettingField) {
  if (!Array.isArray(value)) return undefined;
  const texts = value.flatMap((item) => {
    if (itemField) {
      const formatted = formatSummaryValue(itemField, item);
      if (formatted) return [formatted];
    }
    if (typeof item === "string" && item.trim()) return [item.trim()];
    if (typeof item === "number" && Number.isFinite(item)) return [String(item)];
    if (typeof item === "boolean") return [item ? t("Yes") : t("No")];
    return [];
  });
  if (!texts.length) return undefined;
  return texts.length > 1 ? `${texts[0]} (+${texts.length - 1})` : texts[0];
}

function hasMatch(value: unknown, accept: (item: unknown) => boolean) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.some((item) => accept(item));
}

function treeNodes(value: unknown): FormObjectValue[] {
  const nodes: FormObjectValue[] = [];
  const seen = new Set<FormObjectValue>();
  const walk = (raw: unknown) => {
    for (const item of objectList(raw)) {
      if (seen.has(item)) continue;
      seen.add(item);
      nodes.push(item);
      walk(item.children);
    }
  };
  walk(value);
  return nodes;
}

function objectList(value: unknown): FormObjectValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is FormObjectValue => Boolean(item) && typeof item === "object" && !Array.isArray(item));
}

function asRecord(value: unknown): FormObjectValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as FormObjectValue : undefined;
}

function readText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function markdownText(value: unknown) {
  const content =
    value && typeof value === "object" && !Array.isArray(value) && (value as { kind?: unknown }).kind === "markdown" && typeof (value as { content?: unknown }).content === "string"
      ? (value as { content: string }).content
      : "";
  return readText(stripMarkdownAssetTokens(content).replace(/\s+/g, " "));
}

function htmlText(value: unknown) {
  const content =
    value && typeof value === "object" && !Array.isArray(value) && typeof (value as { content?: unknown }).content === "string"
      ? (value as { content: string }).content
      : "";
  return readText(content.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
}

function readAssetId(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) && typeof (value as { id?: unknown }).id === "string" && (value as { id: string }).id
    ? (value as { id: string }).id
    : undefined;
}

function fieldIsVisible(field: SettingField, value: FormObjectValue) {
  const when = field.visibleWhen;
  if (!when) return true;
  const all = when.all?.every((condition) => matchSettingCondition(value, condition)) ?? true;
  const any = when.any?.length ? when.any.some((condition) => matchSettingCondition(value, condition)) : true;
  return all && any;
}

function matchSettingCondition(
  value: FormObjectValue,
  condition: { field: string; operator: string; value?: unknown },
) {
  return settingConditionMatchesValue(condition.operator, value[condition.field], condition.value);
}

function collectModuleImageRefs(
  fields: readonly SettingField[],
  value: FormObjectValue,
  depth: number,
): Array<{ reference: string; id: string }> {
  if (depth > summaryDepthLimit) return [];
  const refs: Array<{ reference: string; id: string }> = [];
  for (const field of fields) {
    if (summaryStructure[field.type] === "paragraph" || !fieldIsVisible(field, value)) continue;
    const raw = value[field.id];
    const reference = summaryReference[field.type];
    if (reference !== "none") {
      refs.push(...moduleImageReferences[reference](raw));
      continue;
    }
    if (moduleImageWalks[summaryStructure[field.type]](field, raw, depth, refs)) continue;
  }
  return refs;
}

function moduleRefsFromValue(value: unknown) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.flatMap((item) => {
    if (!isCmsModuleRef(item)) return [];
    const moduleKey = moduleKeyFromReference(item.reference);
    return moduleKey ? [{ reference: moduleKey, id: item.id }] : [];
  });
}

function moduleRefsFromLinks(value: unknown) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.flatMap((item) => {
    const link = coerceCmsEditorLink(item);
    if (!link || cmsStoredLinkRole(link.reference) !== "module") return [];
    const moduleKey = moduleKeyFromReference(link.reference);
    return moduleKey ? [{ reference: moduleKey, id: link.id }] : [];
  });
}

const moduleImageReferences = {
  none: () => [],
  module: (raw: unknown) => moduleRefsFromValue(raw),
  link: (raw: unknown) => moduleRefsFromLinks(raw),
} satisfies Record<SummaryReference, (raw: unknown) => Array<{ reference: string; id: string }>>;

function scalarReferenceDetail(field: SettingField, raw: unknown): CmsSettingSummaryDetail | undefined {
  if (summaryStructure[field.type] !== "array") return undefined;
  const value = flattenStoredList(raw);
  const kind = referenceDetail(summaryRole(summaryReference, field.itemValue?.type, "none"), value);
  return kind ? { kind, key: field.id, label: field.label, value } : undefined;
}

function flattenStoredList(value: unknown) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return list.flatMap((item) => Array.isArray(item) ? item : [item]);
}

function mediaOf(type: string | undefined) {
  return summaryRole(summaryMedia, type, "none" as const);
}

function isAssetSettingType(type: string | undefined) {
  return summaryMediaUse[mediaOf(type)] === "card";
}

function isCountedListType(type: string | undefined) {
  return summaryMediaUse[mediaOf(type)] !== "skip";
}

const referenceDetectors = {
  none: () => undefined,
  link: (raw: unknown) => hasMatch(raw, (item) => Boolean(coerceCmsEditorLinkValue(item))) ? "link" as const : undefined,
  module: (raw: unknown) => hasMatch(raw, isCmsModuleRef) ? "module" as const : undefined,
} satisfies Record<SummaryReference, (raw: unknown) => Exclude<SummaryReference, "none"> | undefined>;

function referenceDetail(kind: SummaryReference, raw: unknown): Exclude<SummaryReference, "none"> | undefined {
  return referenceDetectors[kind](raw);
}

function tableColumnWidth(field: SettingField, parent: FormObjectValue): number | undefined {
  if (!field.columnForm) return field.columns?.length;
  return resolveTableColumns(field.columns ?? [], field.columnForm, field.id, parent).length;
}

function tableRowDetail(field: SettingField, raw: unknown, parent: FormObjectValue): CmsSettingSummaryDetail | undefined {
  if (summaryStructure[field.type] !== "table" || !Array.isArray(raw)) return undefined;
  const width = tableColumnWidth(field, parent);
  const rows = raw.filter((row) => isCmsTableRow(row, width));
  if (!rows.length) return undefined;
  return { kind: "text", key: field.id, label: field.label, text: String(rows.length) };
}

function assetCountDetail(field: SettingField, raw: unknown): CmsSettingSummaryDetail | undefined {
  if (!isCountedListType(field.type)) return undefined;
  const count = listedAssetIds(raw).length;
  if (count < 2) return undefined;
  return { kind: "text", key: field.id, label: field.label, text: String(count) };
}

function scalarAssetList(field: SettingField, raw: unknown): CmsSettingSummaryMatch | undefined {
  if (summaryStructure[field.type] !== "array" || !isAssetSettingType(field.itemValue?.type)) return undefined;
  const ids = listedAssetIds(raw);
  const imageId = ids[0];
  if (!imageId) return undefined;
  return {
    imageId,
    moreFields: 0,
    details: ids.length > 1 ? [{ kind: "text", key: `${field.id}/count`, label: field.label, text: String(ids.length) }] : [],
  };
}

function listedAssetIds(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return list.flatMap((item) => {
    if (Array.isArray(item)) return listedAssetIds(item);
    const id = readAssetId(item);
    return id ? [id] : [];
  });
}

function readFirstAssetId(value: unknown) {
  const items = Array.isArray(value) ? value : [value];
  for (const item of items) {
    const id = readAssetId(item);
    if (id) return id;
  }
  return undefined;
}
