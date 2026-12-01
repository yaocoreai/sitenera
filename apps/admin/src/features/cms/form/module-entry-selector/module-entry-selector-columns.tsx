import { formatPoint, formatPoints } from "../point-format";
import { format } from "date-fns";
import type { ReactNode } from "react";
import type { CmsAssetType } from "../../contract/asset-type.ts";
import type { CmsResourceName } from "../../contract/resource-name.ts";
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "../../contract/value-resource.ts";
import { cmsModuleKindHasPages, type CmsModuleKind } from "../../contract/module-kind.ts";
import type { CmsBranchValueType } from "../../contract/value-walk.ts";
import type { ColumnValueRegistry, ColumnValueRendererProps } from "@admin/common/data/column-value";
import { useColumnValueRenderer } from "@admin/common/data/column-value-context";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { ObjectSummaryMedia, SummaryLine } from "@admin/common/form/object/object-summary-media";
import { cmsAssetBrowserUrl } from "../../assets/lib/browser-url";
import {
  CmsAssetCardVisual,
  resolvedCmsAssetCardFields,
} from "../../assets/components/asset-card-visual";
import { AudioLines, Boxes, Braces, ExternalLink, File, Image, Link, List, ListTree, Video } from "lucide-react";
import { CmsColorValue } from "../color-value";
import {
  extractRichTextPlainText,
  formatAssetReference,
  isCmsEditorLinkValue,
  joinCmsAddress,
  parseCmsReference,
  type CmsEditorLinkValue,
  type ParsedCmsReference,
  type CmsResolvedEditorResource,
} from "../editor-document";
import { editorAssetPreviewMimeType } from "../editor-asset-preview";
import { formatPriceAmount, readPriceAmount } from "../price";
import { stripMarkdownAssetTokens } from "@admin/common/editor/markdown/assets";
import { structuredColumnLead } from "../setting-summary-match";
import { buildCmsObjectSummary, buildCmsSettingSummary } from "../setting-summary";
import { cmsStructuredSummaryInput } from "../setting-fields";
import { cmsSettingTypes, type CmsSettingType, type SettingField } from "../../theme/data/settings";
import { isActiveCmsValueType } from "../published-app-form";
import type { FormObjectValue } from "@admin/common/form/types";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "../../contract/translation-projection.ts";
import {
  CmsStructuredValue,
  formatCmsStructuredValue,
} from "../structured-value";
import { SiteModuleEntryIdentityCell } from "../../modules/components/site-module-entry-columns";
import { pageEntryPublicPath } from "../../modules/lib/site-module";
import { columnVisibleCount, type CmsColumnLinkPreview } from "../column-labels";
import { cmsEntryQueryColumns } from "../query-fields";
import type { ModuleEntryOption, ModuleEntryOptionSchema } from "./types";
import { t, useExactUiText } from "@admin/common/i18n";

export function createModuleEntrySelectorColumns(
  schema?: ModuleEntryOptionSchema,
  options?: Readonly<{
    labels?: ReadonlyMap<string, string>;
    images?: ReadonlyMap<string, string>;
    assets?: ReadonlyMap<string, CmsResolvedEditorResource>;
    previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
    showSortOrder?: boolean;
    showCreatedAt?: boolean;
    constrainWidth?: boolean;
    routePrefix?: string;
    defaultTemplateKey?: string | null;
    templateNames?: Readonly<Record<string, string>>;
    parentModuleKey?: string | null;
    parentPaths?: ReadonlyMap<string, string>;
    parents?: ReadonlyMap<string, Readonly<{
      label?: string;
      href?: string;
      remark?: string;
      image?: { url?: string };
    }>>;
  }>,
): AppTableColumnDef<ModuleEntryOption>[] {
  const constrainWidth = options?.constrainWidth !== false;
  const width = (size: number) => (constrainWidth ? { size } : {});
  const columnMeta = (label: string, pin?: "left") =>
    constrainWidth
      ? { label, ...(pin ? { pin } : {}) }
      : {
          label,
          fitContent: true as const,
          className:
            "w-max whitespace-nowrap break-normal [&_.truncate]:overflow-visible [&_.truncate]:text-clip [&_.line-clamp-2]:line-clamp-none [&_.line-clamp-2]:overflow-visible [&_.line-clamp-2]:whitespace-nowrap [&_.min-w-0]:min-w-max",
          headerClassName: "w-max whitespace-nowrap",
        };
  const identityColumn: AppTableColumnDef<ModuleEntryOption> = {
    id: "remark",
    accessorFn: (row) => row.remark ?? "",
    header: ({ column }) => (
      <AppTableColumnHeader column={column} title={t("Remark")} sortCycle="desc-asc-none" />
    ),
    ...width(280),
    enableSorting: true,
    meta: columnMeta("Remark", "left"),
    cell: ({ row }) => (
      <SiteModuleEntryIdentityCell
        entry={row.original}
        defaultTemplateKey={options?.defaultTemplateKey}
        templateNames={options?.templateNames}
      />
    ),
  };
  return [
    identityColumn,
    {
      id: "entry",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Entry")} />,
      ...width(240),
      enableSorting: false,
      meta: columnMeta("Entry"),
      cell: ({ row }) => (
        <EntrySummary
          entry={row.original}
          moduleType={schema?.module.type}
          moduleName={schema?.module.name}
          routePrefix={options?.routePrefix}
          images={options?.images}
        />
      ),
    },
    ...(options?.parentPaths || (schema?.module.type && cmsModuleKindHasPages(schema.module.type))
      ? [
          {
            id: "parentEntryId",
            accessorFn: (row) => row.parentEntryId ?? "",
            header: ({ column }) => (
              <AppTableColumnHeader column={column} title={t("Parent entry")} sortCycle="desc-asc-none" />
            ),
            ...width(240),
            enableSorting: true,
            meta: columnMeta("Parent entry"),
            cell: ({ row }) => (
              <ParentEntryCell
                entry={row.original}
                parentModuleKey={options?.parentModuleKey}
                parents={options?.parents}
                path={row.original.parentEntryId ? options?.parentPaths?.get(row.original.parentEntryId) : undefined}
              />
            ),
          } satisfies AppTableColumnDef<ModuleEntryOption>,
        ]
      : []),
    ...(options?.showCreatedAt
      ? [
          {
            accessorKey: "createdAt",
            header: ({ column }) => (
              <AppTableColumnHeader column={column} title={t("Created")} sortCycle="desc-asc-none" />
            ),
            ...width(168),
            enableSorting: true,
            meta: columnMeta("Created"),
            cell: ({ row }) => (
              <span className="whitespace-nowrap text-sm">
                {formatEntryCreatedAt(row.original.createdAt)}
              </span>
            ),
          } satisfies AppTableColumnDef<ModuleEntryOption>,
        ]
      : []),
    ...(options?.showSortOrder === false
      ? []
      : [
          {
            accessorKey: "sortOrder",
            header: ({ column }) => (
              <AppTableColumnHeader column={column} title={t("Order")} sortCycle="desc-asc-none" />
            ),
            ...width(90),
            enableSorting: true,
            meta: columnMeta("Order"),
            cell: ({ row }) => (
              <span className="font-mono text-sm">{row.original.sortOrder}</span>
            ),
          } satisfies AppTableColumnDef<ModuleEntryOption>,
        ]),
    ...(schema?.columns ?? []).filter((field) => isActiveCmsValueType(field.type) && field.type !== "paragraph").map<AppTableColumnDef<ModuleEntryOption>>(
      (field) => ({
        id: `field:${field.key}`,
        accessorFn: (row) => row.fields[field.key],
        ...width(field.width ?? columnWidthForType(field.type)),
        enableSorting: !cmsEntryQueryColumns.has(field.key),
        meta: columnMeta(field.label),
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={field.label} sortCycle="desc-asc-none" />
        ),
        cell: ({ row }) => {
          const summary = cmsStructuredSummaryInput(field);
          return (
            <ModuleEntryColumnValue
              type={field.type}
              value={Object.hasOwn(row.original.fields, field.key) ? row.original.fields[field.key] : undefined}
              fields={summary?.fields}
              summaryLabel={summary?.label}
              labels={options?.labels}
              images={options?.images}
              assets={options?.assets}
              previews={options?.previews}
            />
          );
        },
      }),
    ),
  ];
}

function formatEntryCreatedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "—";
  return format(date, "yyyy-MM-dd HH:mm");
}

function storedColumnLinks(value: unknown) {
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => (isCmsEditorLinkValue(item) ? [item] : []));
}

function columnDetail(title: string, href?: string, parts?: readonly string[]) {
  return joinCmsAddress([href, ...(parts ?? [])], title) || undefined;
}

function columnLinkPreview(
  link: { reference: string; id: string },
  labels?: ReadonlyMap<string, string>,
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>,
) {
  const key = `${link.reference}:${link.id}`;
  const preview = previews?.get(key);
  const title = preview?.title || labels?.get(key);
  const href = preview?.href;
  const image = preview?.image ? cmsAssetBrowserUrl(preview.image) : undefined;
  const parts = preview?.parts;
  if (!title && !href && !image && !parts?.length) return undefined;
  return { title, href, image, parts };
}

function newWindowMark(target?: string) {
  if (target !== "_blank") return undefined;
  return (
    <LabelIconTooltip label={t("New window")}>
      <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-label={t("New window")} />
    </LabelIconTooltip>
  );
}

function ColumnReferenceRow({
  title,
  detail,
  icon,
  image,
  media,
  titleLeading,
}: {
  title: string;
  detail?: string;
  icon: ReactNode;
  image?: { src: string; alt: string };
  media?: ReactNode;
  titleLeading?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <ObjectSummaryMedia
        media={media}
        image={image}
        icon={icon}
        fallbackAlt={title}
      />
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1">
          {titleLeading}
          <div className="truncate text-sm" title={title}>
            {title}
          </div>
        </div>
        {detail ? (
          <div className="truncate font-mono text-[10px] leading-none text-muted-foreground" title={detail}>
            {detail}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ColumnStructuredSummary({
  type,
  value,
  fields,
  summaryLabel,
}: {
  type: CmsBranchValueType;
  value: unknown;
  fields?: readonly SettingField[];
  summaryLabel?: string;
}) {
  const lead = structuredColumnLead(type, value, fields);
  if (!lead) return <CmsStructuredValue type={type} value={value} />;
  const record = lead.record ?? scalarSummaryRecord(fields, value);
  if (fields?.length && record) {
    const summary = (type === "object" ? buildCmsObjectSummary : buildCmsSettingSummary)(fields, record, summaryLabel || lead.title);
    const title = summary.title || summaryLabel || lead.title;
    const titleText = typeof title === "string" ? title : summaryLabel || lead.title;
    return (
      <ColumnReferenceList extra={lead.extra}>
        <div className="flex min-w-0 items-center gap-2">
          <ObjectSummaryMedia media={summary.media} fallbackAlt={titleText} />
          <div className="min-w-0">
            <SummaryLine className="truncate text-sm font-semibold">{title}</SummaryLine>
            {summary.description ? (
              <SummaryLine className="truncate text-xs text-muted-foreground">{summary.description}</SummaryLine>
            ) : null}
          </div>
        </div>
      </ColumnReferenceList>
    );
  }
  return (
    <ColumnReferenceList extra={lead.extra}>
      <ColumnReferenceRow
        title={lead.title}
        detail={lead.description}
        icon={structuredColumnIcon(type)}
      />
    </ColumnReferenceList>
  );
}

function scalarSummaryRecord(
  fields: readonly SettingField[] | undefined,
  value: unknown,
): FormObjectValue | undefined {
  if (fields?.length !== 1 || fields[0]?.id !== "value" || !Array.isArray(value) || value.length === 0) return undefined;
  const first = value[0];
  if (first && typeof first === "object") return undefined;
  return { value: first };
}

const structuredIcons = {
  object: Braces,
  array: List,
  tree: ListTree,
} satisfies Record<CmsBranchValueType, typeof Braces>;

function structuredColumnIcon(type: CmsBranchValueType) {
  const Icon = structuredIcons[type];
  return <Icon className="size-4" />;
}

const assetIcons = {
  image: Image,
  video: Video,
  audio: AudioLines,
  file: File,
} satisfies Record<CmsAssetType, typeof File>;

function assetTypeIcon(type: string) {
  const Icon = Object.hasOwn(assetIcons, type) ? assetIcons[type as keyof typeof assetIcons] : File;
  return <Icon className="size-4" />;
}

function ParentEntryCell({
  entry,
  parentModuleKey,
  parents,
  path,
}: {
  entry: ModuleEntryOption;
  path?: string;
  parentModuleKey?: string | null;
  parents?: ReadonlyMap<string, Readonly<{
    label?: string;
    href?: string;
    remark?: string;
    image?: { url?: string };
  }>>;
}) {
  const parentId = entry.parentEntryId;
  if (!parentId) return <span className="text-sm text-muted-foreground">—</span>;
  const parent = parentModuleKey ? parents?.get(`${parentModuleKey}:${parentId}`) : undefined;
  const title = path || parent?.label || parentId;
  const image = parent?.image?.url ? cmsAssetBrowserUrl(parent.image.url) : undefined;
  const detail = joinCmsAddress([
    parent?.href && parent.href !== title ? parent.href : undefined,
    parent?.remark,
  ], title) || undefined;
  return (
    <ColumnReferenceRow
      title={title}
      detail={detail}
      icon={<Boxes className="size-4" />}
      image={image ? { src: image, alt: title } : undefined}
    />
  );
}

function EntrySummary({
  entry,
  moduleType,
  moduleName,
  routePrefix,
  images,
}: {
  entry: ModuleEntryOption;
  moduleType?: CmsModuleKind;
  moduleName?: string;
  routePrefix?: string;
  images?: ReadonlyMap<string, string>;
}) {
  const exactText = useExactUiText();
  const title = entry.presentation.title || entry.id;
  const image = presentationImageSrc(entry.presentation.image, images);
  const name = moduleName?.trim();
  const detail = moduleType && cmsModuleKindHasPages(moduleType)
    ? entry.page?.fullPath || pageEntryPublicPath(routePrefix ?? "", entry.page?.routeKey, entry.id)
    : (name ? exactText(name) : undefined);
  return (
    <ColumnReferenceRow
      title={title}
      detail={detail && detail !== title ? detail : undefined}
      icon={<Boxes className="size-4" />}
      image={image ? { src: image, alt: title } : undefined}
    />
  );
}

function EntryOuterLink({
  link,
  labels,
  previews,
}: {
  link?: CmsEditorLinkValue;
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  if (!link) return null;
  if ("href" in link) {
    return (
      <ColumnReferenceRow
        title={link.href}
        icon={<Link className="size-4" />}
        titleLeading={newWindowMark(link.target)}
      />
    );
  }
  const preview = columnLinkPreview(link, labels, previews);
  const parsed = parseCmsReference(link.reference);
  const fallback = parsed?.kind === "module" ? `${parsed.moduleKey} · ${link.id}` : link.id;
  const title = preview?.title || fallback;
  return (
    <ColumnReferenceRow
      title={title}
      detail={columnDetail(title, preview?.href, preview?.parts)}
      icon={<Link className="size-4" />}
      image={preview?.image ? { src: preview.image, alt: title } : undefined}
      titleLeading={newWindowMark(link.target)}
    />
  );
}

function EntryLinkColumn({
  value,
  labels,
  previews,
}: {
  value: unknown;
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const links = storedColumnLinks(value);
  if (links.length === 0) return <span className="text-sm text-muted-foreground">—</span>;
  const visible = links.slice(0, columnVisibleCount);
  return (
    <ColumnReferenceList extra={links.length - visible.length}>
      {visible.map((link, index) => (
        <EntryOuterLink
          key={"href" in link ? `${link.href}:${index}` : `${link.reference}:${link.id}:${index}`}
          link={link}
          labels={labels}
          previews={previews}
        />
      ))}
    </ColumnReferenceList>
  );
}

export function presentationImageSrc(
  image: ModuleEntryOption["presentation"]["image"],
  images?: ReadonlyMap<string, string>,
) {
  if (!image) return undefined;
  const src = image.url ?? images?.get(`${formatAssetReference("image")}:${image.assetId}`);
  return src ? cmsAssetBrowserUrl(src) : undefined;
}

function knownSettingType(type: string | undefined): CmsSettingType | undefined {
  if (!type || !isActiveCmsValueType(type)) return undefined;
  return (cmsSettingTypes as readonly string[]).includes(type) ? type as CmsSettingType : undefined;
}

const narrowColumnWidth = 180;
const wideColumnWidth = 240;
type ColumnScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsLinkValueTypeName | CmsJsonValueType>;

function withResourceValue<T>(
  scalars: Record<ColumnScalarType, T>,
  resourceValue: (resource: CmsResourceName) => T,
  walkValue: (walk: CmsBranchValueType) => T,
  stringValue: T,
  documentValue: (type: CmsDocumentValueType) => T,
  linkValue: T,
  jsonValue: (type: CmsJsonValueType) => T,
) {
  const record = {} as Record<CmsSettingType, T>;
  for (const type of cmsSettingTypes) {
    const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
    const walk = shape?.walk;
    if (walk && walk !== "none") record[type] = walkValue(walk);
    else if (isCmsValueProjection(type, "string")) record[type] = stringValue;
    else if (isCmsDocumentValueType(type)) record[type] = documentValue(type);
    else if (isCmsLinkValueType(type)) record[type] = linkValue;
    else if (isCmsValueProjection(type, "json")) record[type] = jsonValue(type);
    else if (shape?.resource) record[type] = resourceValue(shape.resource);
    else record[type] = scalars[type as ColumnScalarType];
  }
  return record;
}

const columnWidths = withResourceValue<number>({
  code: narrowColumnWidth,
  number: narrowColumnWidth,
  slider: narrowColumnWidth,
  point: narrowColumnWidth,
  points: narrowColumnWidth,
  switch: narrowColumnWidth,
  select: narrowColumnWidth,
  color: narrowColumnWidth,
  date: narrowColumnWidth,
  time: narrowColumnWidth,
  datetime: narrowColumnWidth,
  price: narrowColumnWidth,
  paragraph: narrowColumnWidth,
}, () => wideColumnWidth, () => wideColumnWidth, narrowColumnWidth, () => narrowColumnWidth, wideColumnWidth, () => narrowColumnWidth);

function columnWidthForType(type: string) {
  const known = knownSettingType(type);
  return known ? columnWidths[known] : narrowColumnWidth;
}

function storedDisplay(record: Record<string, unknown>) {
  return typeof record.display === "string" && record.display.trim()
    ? record.display.trim()
    : undefined;
}

function columnStoredRefs(value: unknown, kind: ParsedCmsReference["kind"]) {
  const items = Array.isArray(value) ? value : [value];
  const references = items.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.reference !== "string" || typeof record.id !== "string" || !record.id) return [];
    const parsed = parseCmsReference(record.reference);
    if (!parsed || parsed.kind !== kind) return [];
    return [{
      reference: parsed.reference,
      id: record.id,
      assetType: parsed.kind === "asset" ? parsed.assetType : undefined,
      display: storedDisplay(record),
    }];
  });
  if (references.length === 0) return undefined;
  return references;
}

function ColumnAssetRow({
  reference,
  id,
  assetType,
  display,
  assets,
  images,
  labels,
  previews,
}: {
  reference: string;
  id: string;
  assetType?: string;
  display?: string;
  assets?: ReadonlyMap<string, CmsResolvedEditorResource>;
  images?: ReadonlyMap<string, string>;
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const key = `${reference}:${id}`;
  const asset = assets?.get(key) ?? assets?.get(id);
  const fileKey = `${formatAssetReference("file")}:${id}`;
  const preview = previews?.get(key) ?? previews?.get(fileKey);
  const name = asset?.name?.trim() || preview?.title || labels?.get(key) || labels?.get(fileKey) || display || id;
  const stored = images?.get(key) ?? images?.get(fileKey);
  const detail = asset
    ? `${asset.type}${asset.provider ? ` · ${asset.provider}` : ""}`
    : preview?.detail;
  return (
    <ColumnReferenceRow
      title={name}
      detail={detail}
      icon={assetTypeIcon(asset?.type || assetType || "file")}
      media={
        asset ? (
          <CmsAssetCardVisual
            {...resolvedCmsAssetCardFields(asset)}
            mimeType={editorAssetPreviewMimeType(asset) ?? `${asset.type}/`}
            sizes="32px"
            iconClassName="size-4 text-muted-foreground"
            className="size-full"
          />
        ) : undefined
      }
      image={!asset && stored ? { src: cmsAssetBrowserUrl(stored), alt: name } : undefined}
    />
  );
}

function ColumnModuleRow({
  reference,
  id,
  display,
  labels,
  previews,
}: {
  reference: string;
  id: string;
  display?: string;
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const key = `${reference}:${id}`;
  const preview = previews?.get(key);
  const parsed = parseCmsReference(reference);
  const moduleKey = parsed?.kind === "module" ? parsed.moduleKey : undefined;
  const fallback = moduleKey ? `${moduleKey} · ${id}` : id;
  const title = preview?.title || labels?.get(key) || display || fallback;
  const image = preview?.image ? cmsAssetBrowserUrl(preview.image) : undefined;
  const detail = preview
    ? columnDetail(title, preview.href ?? moduleKey, [
        ...(preview.remark ? [preview.remark] : []),
        ...(preview.parts ?? []),
      ])
    : undefined;
  return (
    <ColumnReferenceRow
      title={title}
      detail={detail}
      icon={<Boxes className="size-4" />}
      image={image ? { src: image, alt: title } : undefined}
    />
  );
}


function ColumnReferenceList({
  children,
  extra,
}: {
  children: ReactNode;
  extra: number;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0">{children}</div>
      {extra > 0 ? (
        <span className="shrink-0 text-xs text-muted-foreground">+{extra}</span>
      ) : null}
    </div>
  );
}

export function ModuleEntryColumnValue(props: {
  type?: string;
  value: unknown;
  fields?: readonly SettingField[];
  summaryLabel?: string;
  labels?: ReadonlyMap<string, string>;
  images?: ReadonlyMap<string, string>;
  assets?: ReadonlyMap<string, CmsResolvedEditorResource>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const registered = useColumnValueRenderer(props.type);
  if (registered) {
    const rendered = registered({
      type: props.type ?? "",
      value: props.value,
      fields: props.fields,
      summaryLabel: props.summaryLabel,
      labels: props.labels,
      images: props.images,
      assets: props.assets as ColumnValueRendererProps["assets"],
      previews: props.previews as ColumnValueRendererProps["previews"],
    });
    if (rendered !== undefined) return rendered;
  }
  return renderBuiltinModuleEntryColumnValue(props);
}

type ColumnCellInput = {
  value: unknown;
  fields?: readonly SettingField[];
  summaryLabel?: string;
  labels?: ReadonlyMap<string, string>;
  images?: ReadonlyMap<string, string>;
  assets?: ReadonlyMap<string, CmsResolvedEditorResource>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
};

const columnPlain: (input: ColumnCellInput) => undefined = () => undefined;

function columnLinkCell({ value, labels, previews }: ColumnCellInput) {
  return <EntryLinkColumn value={value} labels={labels} previews={previews} />;
}

function columnStructuredCell(type: CmsBranchValueType) {
  return ({ value, fields, summaryLabel }: ColumnCellInput) => (
    <ColumnStructuredSummary type={type} value={value} fields={fields} summaryLabel={summaryLabel} />
  );
}


function columnModuleCell({ value, labels, previews }: ColumnCellInput) {
  const modules = columnStoredRefs(value, "module");
  if (!modules?.length) return undefined;
  const visible = modules.slice(0, columnVisibleCount);
  return (
    <ColumnReferenceList extra={modules.length - visible.length}>
      {visible.map((item, index) => (
        <ColumnModuleRow
          key={`${item.reference}:${item.id}:${index}`}
          reference={item.reference}
          id={item.id}
          display={item.display}
          labels={labels}
          previews={previews}
        />
      ))}
    </ColumnReferenceList>
  );
}

function columnAssetCell({ value, labels, images, assets, previews }: ColumnCellInput) {
  const assetRefs = columnStoredRefs(value, "asset");
  if (!assetRefs?.length) return undefined;
  const visible = assetRefs.slice(0, columnVisibleCount);
  return (
    <ColumnReferenceList extra={assetRefs.length - visible.length}>
      {visible.map((item, index) => (
        <ColumnAssetRow
          key={`${item.reference}:${item.id}:${index}`}
          reference={item.reference}
          id={item.id}
          assetType={item.assetType}
          display={item.display}
          assets={assets}
          images={images}
          labels={labels}
          previews={previews}
        />
      ))}
    </ColumnReferenceList>
  );
}

const resourceColumnCells = {
  asset: columnAssetCell,
  module: columnModuleCell,
} satisfies Record<CmsResourceName, (input: ColumnCellInput) => ReactNode | undefined>;

const columnJsonCells = {
  table: ({ value }) => <CmsStructuredValue type="table" value={value} />,
  json: columnPlain,
} satisfies Record<CmsJsonValueType, (input: ColumnCellInput) => ReactNode | undefined>;

const columnCells = withResourceValue<(input: ColumnCellInput) => ReactNode | undefined>({
  paragraph: () => null,
  color: ({ value }) => <CmsColorValue value={value} />,
  code: columnPlain,
  number: columnPlain,
  slider: columnPlain,
  point: ({ value }) => formatPoint(value),
  points: ({ value }) => formatPoints(value),
  switch: columnPlain,
  select: columnPlain,
  date: columnPlain,
  time: columnPlain,
  datetime: columnPlain,
  price: columnPlain,
}, (resource) => resourceColumnCells[resource], columnStructuredCell, columnPlain, () => columnPlain, columnLinkCell, (type) => columnJsonCells[type]);

export function cmsBuiltinColumnValues(names: readonly string[]): ColumnValueRegistry {
  const registry: ColumnValueRegistry = {};
  for (const name of names) {
    if (!(cmsSettingTypes as readonly string[]).includes(name)) continue;
    const render = columnCells[name as CmsSettingType];
    if (!render || render === columnPlain) continue;
    registry[name] = (props) => render({
      value: props.value,
      fields: props.fields as ColumnCellInput["fields"],
      summaryLabel: props.summaryLabel,
      labels: props.labels,
      images: props.images,
      assets: props.assets as ColumnCellInput["assets"],
      previews: props.previews as ColumnCellInput["previews"],
    });
  }
  return registry;
}

function renderBuiltinModuleEntryColumnValue({
  type,
  value,
  fields,
  summaryLabel,
  labels,
  images,
  assets,
  previews,
}: ColumnCellInput & { type?: string }) {
  const known = knownSettingType(type);
  if (known) {
    const rendered = columnCells[known]({ value, fields, summaryLabel, labels, images, assets, previews });
    if (rendered !== undefined) return rendered;
  }
  const formatOptions = { labels, type };
  return (
    <span
      className="line-clamp-2 text-sm"
      title={formatModuleEntryColumnValue(value, { ...formatOptions, full: true })}
    >
      {formatModuleEntryColumnValue(value, formatOptions)}
    </span>
  );
}

const abbreviatedLength = 80;

const columnTextMiss = () => undefined;

function structuredColumnText(type: CmsBranchValueType) {
  return (value: unknown, limit: number, fields?: readonly SettingField[]) => {
    const lead = structuredColumnLead(type, value, fields);
    if (!lead) return t("Unset");
    const body = [lead.title, lead.description].filter(Boolean).join(" · ");
    const text = lead.extra > 0 ? `${body} (+${lead.extra})` : body;
    return abbreviate(text, limit);
  };
}

type ColumnEarlyText = (value: unknown, limit: number, fields?: readonly SettingField[]) => string | undefined;

const columnJsonEarlyText = {
  table: (value) => formatCmsStructuredValue("table", value),
  json: columnTextMiss,
} satisfies Record<CmsJsonValueType, ColumnEarlyText>;

const columnEarlyText = withResourceValue<ColumnEarlyText>({
  paragraph: () => "",
  price: (value) => {
    const amount = readPriceAmount(value);
    return amount === undefined ? "—" : formatPriceAmount(amount);
  },
  code: columnTextMiss,
  number: columnTextMiss,
  slider: columnTextMiss,
  point: formatPoint,
  points: formatPoints,
  switch: columnTextMiss,
  select: columnTextMiss,
  color: columnTextMiss,
  date: columnTextMiss,
  time: columnTextMiss,
  datetime: columnTextMiss,
}, () => columnTextMiss, structuredColumnText, columnTextMiss, () => columnTextMiss, columnTextMiss, (type) => columnJsonEarlyText[type]);

const htmlColumnText: ColumnEarlyText = (value, limit) => abbreviate(htmlDocumentExcerpt(value), limit);
const markdownColumnText: ColumnEarlyText = (value, limit) => abbreviate(markdownDocumentExcerpt(value), limit);
const richColumnText: ColumnEarlyText = (value, limit) => abbreviate(extractRichTextPlainText(value), limit);
const documentColumnText = {
  html: htmlColumnText,
  markdown: markdownColumnText,
  rich: richColumnText,
} satisfies Record<CmsDocumentValueType, ColumnEarlyText>;

const columnPresentText = withResourceValue<ColumnEarlyText>({
  code: (value, limit) => {
    const content = value && typeof value === "object" && !Array.isArray(value) && typeof (value as { content?: unknown }).content === "string"
      ? (value as { content: string }).content
      : "";
    return content.trim() ? abbreviate(content, limit) : "—";
  },
  number: columnTextMiss,
  slider: columnTextMiss,
  point: formatPoint,
  points: formatPoints,
  switch: columnTextMiss,
  select: columnTextMiss,
  color: columnTextMiss,
  date: columnTextMiss,
  time: columnTextMiss,
  datetime: columnTextMiss,
  price: columnTextMiss,
  paragraph: columnTextMiss,
}, () => columnTextMiss, () => columnTextMiss, columnTextMiss, (type) => documentColumnText[type], columnTextMiss, () => columnTextMiss);

const keepMarkup = false;
const columnRichDocument = {
  json: keepMarkup,
  text: true,
  textarea: true,
  markdown: true,
  rich: true,
  html: true,
  code: true,
  number: true,
  slider: true,
  point: true,
  points: true,
  switch: true,
  select: true,
  color: true,
  date: true,
  time: true,
  datetime: true,
  object: true,
  array: true,
  tree: true,
  table: true,
  price: true,
  file: true,
  files: true,
  image: true,
  images: true,
  audio: true,
  audios: true,
  video: true,
  videos: true,
  link: true,
  links: true,
  module: true,
  modules: true,
  paragraph: true,
} satisfies Record<CmsSettingType, boolean>;

function plainColumnString(value: string, limit: number) {
  return abbreviate(stripMarkup(value), limit);
}

const columnStringText = withResourceValue<(value: string, limit: number) => string>({
  datetime: (value: string, limit: number) => abbreviate(value.trim().replace("T", " ").replace(/Z$/, ""), limit),
  code: plainColumnString,
  number: plainColumnString,
  slider: plainColumnString,
  point: plainColumnString,
  points: plainColumnString,
  switch: plainColumnString,
  select: plainColumnString,
  color: plainColumnString,
  date: plainColumnString,
  time: plainColumnString,
  price: plainColumnString,
  paragraph: plainColumnString,
}, () => plainColumnString, () => plainColumnString, plainColumnString, () => plainColumnString, plainColumnString, () => plainColumnString);

export function formatModuleEntryColumnValue(
  value: unknown,
  options?: Readonly<{
    full?: boolean;
    labels?: ReadonlyMap<string, string>;
    type?: string;
    fields?: readonly SettingField[];
  }>,
): string {
  const limit = options?.full ? Number.POSITIVE_INFINITY : abbreviatedLength;
  const known = knownSettingType(options?.type);
  if (known) {
    const early = columnEarlyText[known](value, limit, options?.fields);
    if (early !== undefined) return early;
  }
  if (value == null) return "—";
  if (known) {
    const present = columnPresentText[known](value, limit);
    if (present !== undefined) return present;
  }
  if ((known ? columnRichDocument[known] : true) && isRichDocumentValue(value)) {
    return abbreviate(extractRichTextPlainText(value), limit);
  }
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (typeof value === "string") {
    return known ? columnStringText[known](value, limit) : plainColumnString(value, limit);
  }
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    if (value.every((item) => typeof item === "string"))
      return abbreviate(value.join(", "), limit);
    const first = formatModuleEntryColumnValue(value[0], {
      full: true,
      labels: options?.labels,
    });
    const summary =
      value.length === 1 ? first : `${first} (+${value.length - 1})`;
    return abbreviate(summary, limit);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.value !== undefined)
      return abbreviate(String(record.value ?? "—"), limit);
    if (typeof record.title === "string") return abbreviate(record.title, limit);
    if (typeof record.href === "string") return abbreviate(record.href, limit);
    if (record.kind === "markdown" && typeof record.content === "string")
      return abbreviate(markdownSourceExcerpt(record.content), limit);
    if (typeof record.content === "string" && Array.isArray(record.references))
      return abbreviate(stripMarkup(record.content), limit);
    const resourceLabel = columnResourceLabel(record, options?.labels);
    if (resourceLabel) return abbreviate(resourceLabel, limit);
    if (typeof record.id === "string") return record.id;
    if ((known ? columnRichDocument[known] : true) && hasNestedRichColumnValue(record)) {
      return abbreviate(extractNestedColumnText(record), limit);
    }
    try {
      return abbreviate(JSON.stringify(record), limit);
    } catch {
      return "—";
    }
  }
  return "—";
}

function isRichDocumentValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.content) || !Array.isArray(record.references)) return false;
  return record.content.length === 0 || record.content.every(isRichBlock);
}

function hasNestedRichColumnValue(value: unknown): boolean {
  if (isRichDocumentValue(value) || isHtmlDocumentValue(value)) return true;
  if (Array.isArray(value)) return value.some(hasNestedRichColumnValue);
  if (!value || typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).some(hasNestedRichColumnValue);
}

function isMarkdownDocumentValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { kind?: unknown; content?: unknown };
  return record.kind === "markdown" && typeof record.content === "string";
}

function isHtmlDocumentValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.kind !== "markdown" && typeof record.content === "string" && Array.isArray(record.references);
}

function markdownDocumentExcerpt(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const content = (value as { kind?: unknown; content?: unknown });
  return content.kind === "markdown" && typeof content.content === "string" ? markdownSourceExcerpt(content.content) : "";
}

function markdownSourceExcerpt(content: string) {
  return stripMarkdownAssetTokens(content).replace(/\s+/g, " ").trim();
}

function htmlDocumentExcerpt(value: unknown) {
  return isHtmlDocumentValue(value)
    ? stripMarkup((value as { content: string }).content)
    : "";
}

function extractNestedColumnText(value: unknown): string {
  if (typeof value === "string") return stripMarkup(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value))
    return value.map(extractNestedColumnText).filter(Boolean).join(" ");
  if (isRichDocumentValue(value)) return extractRichTextPlainText(value);
  if (isMarkdownDocumentValue(value)) return markdownDocumentExcerpt(value);
  if (!value || typeof value !== "object") return "";
  if (isHtmlDocumentValue(value)) {
    return stripMarkup((value as { content: string }).content);
  }
  return Object.values(value as Record<string, unknown>).map(extractNestedColumnText).filter(Boolean).join(" ");
}

function isRichBlock(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.type !== "string") return false;
  if (typeof record.text === "string") return true;
  if (Array.isArray(record.content) || Array.isArray(record.children)) return true;
  if (record.content && typeof record.content === "object" && !Array.isArray(record.content)) {
    const inner = record.content as Record<string, unknown>;
    return Array.isArray(inner.rows) || Array.isArray(inner.cells);
  }
  return false;
}

function columnResourceLabel(
  record: Record<string, unknown>,
  labels?: ReadonlyMap<string, string>,
) {
  if (typeof record.id !== "string" || typeof record.reference !== "string")
    return undefined;
  if (!parseCmsReference(record.reference)) return undefined;
  return labels?.get(`${record.reference}:${record.id}`) ?? record.id;
}

function stripMarkup(value: string) {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function abbreviate(value: string, limit: number) {
  if (!Number.isFinite(limit) || value.length <= limit) return value || "—";
  return `${value.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}
