import { AppForm } from "@admin/common/form/form";
import {
  cmsAssetTypes,
  type CmsAssetType,
  cmsLinkAssetType,
  formatAssetReference,
  cmsEditorDocument,
  cmsValueTypeNames,
  type CmsValueTypeName,
  cmsValueTypeResources,
  cmsValueTypeShape,
  type CmsResourceValueTypeName,
  type CmsBranchValueType,
  cmsSettingTypes,
  createCmsQueryFilterDefaults,
  createCmsQueryFilterFields,
  getFieldCapabilities,
  getFieldStorage,
  fieldReferencesModule,
  isCmsQuerySupportedType,
  ModuleEntryColumnValue,
  themeSettingFormControls,
  toCmsFormFields,
  useCmsFormTypeRegistry,
  useCmsSettingValidation,
  useCmsColumnLabels,
  useCmsSite,
  type CmsColumnLinkPreview,
  type CmsResolvedEditorResource,
  type CmsSettingType,
  type FieldType,
  type ModuleEntryOptionSchema,
  type SettingField,
} from "@admin/features/cms/public";
import { markdownDemoSource } from "./markdown-demo-source";
import { t } from "@admin/common/i18n";
import { useMemo } from "react";

import type { FormFieldSchema } from "@admin/common/form/types";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@admin/common/ui/table";
import { Badge } from "@admin/common/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
const DEMO_MODULE_ID = "00000000-0000-4000-8000-000000000001";
const DEMO_MODULE_KEY = "article";
const DEMO_MODULE_REFERENCE = "page";
const demoModuleKeyById = new Map([[DEMO_MODULE_ID, DEMO_MODULE_REFERENCE]]);
const demoUuid = (suffix: string) =>
  `00000000-0000-4000-8000-0000000000${suffix}`;
const demoAssets = {
  file: { id: demoUuid("a1"), altId: demoUuid("a2"), title: "Product manual", altTitle: "Spec sheet" },
  image: { id: demoUuid("a3"), altId: demoUuid("a4"), title: "Hero image", altTitle: "Gallery image" },
  audio: { id: demoUuid("a5"), altId: demoUuid("a6"), title: "Intro audio", altTitle: "Interview clip" },
  video: { id: demoUuid("a7"), altId: demoUuid("a8"), title: "Product video", altTitle: "Demo reel" },
} as const satisfies Record<CmsAssetType, { readonly id: string; readonly altId: string; readonly title: string; readonly altTitle: string }>;
const demoEntryId = demoUuid("c1");
const demoEntryAltId = demoUuid("c2");
const demoHomeEntryId = "ec957adc-eb7f-4b4d-9415-da41fbddafcd";
const demoHomeEntry = { reference: `module.${DEMO_MODULE_REFERENCE}` as const, id: demoHomeEntryId };
const demoLinkId = demoUuid("d1");
const demoModuleLink = (id: string) => ({
  target: "_self" as const,
  reference: `module.${DEMO_MODULE_KEY}` as const,
  id,
});
function demoAssetColumn(type: CmsAssetType, multiple = false) {
  const asset = demoAssets[type];
  const reference = formatAssetReference(type);
  const first = { reference, id: asset.id };
  return multiple ? [first, { reference, id: asset.altId }] : first;
}
const demoColumnLabels = new Map<string, string>([
  ...cmsAssetTypes.flatMap((type) => {
    const asset = demoAssets[type];
    const reference = formatAssetReference(type);
    return [
      [`${reference}:${asset.id}`, asset.title],
      [`${reference}:${asset.altId}`, asset.altTitle],
    ] as const;
  }),
  [`module.${DEMO_MODULE_KEY}:${demoEntryId}`, "Getting started"],
  [`module.${DEMO_MODULE_KEY}:${demoEntryAltId}`, "Release notes"],
  [`${formatAssetReference(cmsLinkAssetType)}:${demoLinkId}`, "Documentation"],
  [`survey:${demoUuid("form")}`, "Contact form"],
]);
const demoListImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><rect width="80" height="80" fill="#d6d3d1"/><circle cx="58" cy="22" r="8" fill="#fafaf9"/><path d="M0 56 28 32 46 48 60 38 80 56 80 80 0 80Z" fill="#78716c"/></svg>')}`;
const imageReference = formatAssetReference("image");
const demoColumnImages = new Map<string, string>([
  [`${imageReference}:${demoAssets.image.id}`, demoListImage],
  [`${imageReference}:${demoAssets.image.altId}`, demoListImage],
]);
const demoColumnPreviews = new Map<string, CmsColumnLinkPreview>();
for (const type of cmsAssetTypes) {
  const asset = demoAssets[type];
  const reference = formatAssetReference(type);
  demoColumnPreviews.set(`${reference}:${asset.id}`, { detail: type });
  demoColumnPreviews.set(`${reference}:${asset.altId}`, { detail: type });
}
demoColumnPreviews.set(`module.${DEMO_MODULE_KEY}:${demoEntryId}`, {
  title: "Getting started",
  href: "/articles/getting-started",
});
demoColumnPreviews.set(`module.${DEMO_MODULE_KEY}:${demoEntryAltId}`, {
  title: "Release notes",
  href: "/articles/release-notes",
});
demoColumnPreviews.set(`module.${DEMO_MODULE_REFERENCE}:${demoHomeEntryId}`, {
  href: "/",
});
demoColumnPreviews.set(`${formatAssetReference(cmsLinkAssetType)}:${demoLinkId}`, {
  title: "Documentation",
  href: "https://example.com/docs",
});
demoColumnPreviews.set(`survey:${demoUuid("form")}`, {
  title: "Contact form",
  detail: "contact · Survey · published",
});


const assetListDemos = [
  ["files", "file"],
  ["images", "image"],
  ["audios", "audio"],
  ["videos", "video"],
] as const satisfies ReadonlyArray<readonly [CmsSettingType, CmsAssetType]>;
type AssetListDemoCover = [CmsAssetType] extends [(typeof assetListDemos)[number][1]]
  ? [(typeof assetListDemos)[number][1]] extends [CmsAssetType] ? true : never
  : never;
function assetListDemosCover<T extends true>(cover: T) {
  return cover;
}
assetListDemosCover<AssetListDemoCover>(true);

type TypeDemo = Readonly<{
  type: CmsSettingType | "field" | "fields";
  description: string;
  note?: string;
  settingField: SettingField;
  columnSample: unknown;
}>;

const typeDemos: readonly TypeDemo[] = [
  {
    type: "markdown",
    description: "Markdown source with GFM tables, task lists, Mermaid UML previews, and CMS asset references.",
    note: "Edit the source, insert an image, video, audio, or file asset, preview it, or expand the editor.",
    settingField: { type: "markdown", id: "markdown", label: "Markdown", locale: true, default: { kind: "markdown", content: markdownDemoSource, references: [] } },
    columnSample: { kind: "markdown", content: markdownDemoSource, references: [] },
  },
  {
    type: "paragraph",
    description: "Editor-only note. Markdown links in content become anchors. Nothing is stored.",
    note: "Write [label](https://example.com). Only http, https, and mailto open.",
    settingField: {
      type: "paragraph",
      id: "paragraph",
      label: "Paragraph",
      content: "See the [color guide](https://developer.mozilla.org/en-US/docs/Web/CSS/color_value).",
      default: null,
    },
    columnSample: null,
  },
  {
    type: "field",
    description: "Theme setting that stores a field expression for a CMS module.",
    note: "Edit the expression inline or choose a Product variable, then apply the change.",
    settingField: {
      type: "text",
      fieldModules: ["product"],
      id: "field",
      label: "Product field expression",
      default: "{{ entry.fields.total-thickness }}",
    },
    columnSample: null,
  },
  {
    type: "fields",
    description: "Theme setting that offers field variables from multiple candidate modules.",
    note: "Open Variables and choose Product or Article. Use the module key first in each variable path.",
    settingField: {
      type: "text",
      fieldModules: ["product", "article"],
      id: "fields",
      label: "Product or article field expression",
      default: "{{ product.entry.fields.title | default: article.entry.fields.title }}",
    },
    columnSample: null,
  },
  {
    type: "text",
    description: "Single-line text with length and pattern constraints.",
    settingField: {
      type: "text",
      id: "text",
      label: "Text",
      default: "Sitenera",
      required: true,
      minLength: 2,
      maxLength: 40,
    },
    columnSample: "Sitenera",
  },
  {
    type: "textarea",
    description: "Multi-line plain text.",
    settingField: {
      type: "textarea",
      id: "textarea",
      label: "Textarea",
      default: "A complete CMS field catalog.",
      maxLength: 240,
    },
    columnSample: "A complete CMS field catalog.",
  },
  {
    type: "rich",
    description: "Structured rich-text with CMS references.",
    note: "Settings and CMS fields store { content, references }. Datas/Theme render RichTextNode[]. Column shows extracted node text from the stored document, not JSON.",
    settingField: {
      type: "rich",
      id: "rich",
      label: "Rich",
      default: cmsEditorDocument([
        {
          type: "paragraph",
          props: {},
          content: [{ type: "text", text: "Rich text content", styles: {} }],
          children: [],
        },
      ]),
    },
    columnSample: cmsEditorDocument([
      {
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Rich text content", styles: {} }],
        children: [],
      },
    ]),
  },
  {
    type: "html",
    description: "HTML document edited with the CMS-aware visual editor.",
    note: "Setting and Meta both store { content, references } in JSON. Column sample shows the stored document.",
    settingField: {
      type: "html",
      id: "html",
      label: "HTML",
      default: cmsEditorDocument("<p>HTML content</p>"),
    },
    columnSample: cmsEditorDocument("<p>HTML content</p>"),
  },
  {
    type: "code",
    description: "Structured language and source value.",
    settingField: {
      type: "code",
      id: "code",
      label: "Code",
      default: { language: "json", content: '{\n  "enabled": true\n}' },
      languages: ["json", "html", "css", "javascript"],
    },
    columnSample: { language: "json", content: '{"enabled":true}' },
  },
  {
    type: "number",
    description: "Numeric value with min, max, and step.",
    settingField: {
      type: "number",
      id: "number",
      label: "Number",
      default: 12,
      min: 0,
      max: 100,
      step: 1,
    },
    columnSample: 12,
  },
  {
    type: "slider",
    description: "A number on a slider. An omitted range is 0 to 100 with step 1. The value must land on a step, and the max must land on a step.",
    settingField: {
      type: "slider",
      id: "slider",
      label: "Slider",
      default: 40,
      min: 0,
      max: 100,
      step: 5,
      unit: "%",
    },
    columnSample: 40,
  },
  {
    type: "point",
    description: "A point expressed as percentages of the area's width and height.",
    settingField: {
      type: "point",
      id: "point",
      label: "Point",
      area: "16:9",
      default: { x: 25, y: 75 },
    },
    columnSample: { x: 25, y: 75 },
  },
  {
    type: "points",
    description: "An ordered list of points using the same area.",
    settingField: {
      type: "points",
      id: "points",
      label: "Points",
      area: "16:9",
      default: [{ x: 25, y: 75 }, { x: 50, y: 25 }],
    },
    columnSample: [{ x: 25, y: 75 }, { x: 50, y: 25 }],
  },
  {
    type: "switch",
    description: "Yes/No select.",
    settingField: {
      type: "switch",
      id: "switch",
      label: "Switch",
      default: true,
    },
    columnSample: true,
  },
  {
    type: "select",
    description: "Single value selected from options.",
    settingField: {
      type: "select",
      id: "select",
      label: "Select",
      default: "published",
      options: [
        { label: "Draft", value: "draft" },
        { label: "Published", value: "published" },
      ],
    },
    columnSample: "published",
  },
  {
    type: "color",
    description: "Lowercase #rrggbb[aa], transparent, or a linear-gradient.",
    settingField: {
      type: "color",
      id: "color",
      label: "Color",
      default: "#2563eb",
    },
    columnSample: "#2563eb",
  },
  {
    type: "date",
    description: "Calendar date (YYYY-MM-DD).",
    settingField: {
      type: "date",
      id: "date",
      label: "Date",
      default: "2026-09-01",
    },
    columnSample: "2026-09-01",
  },
  {
    type: "time",
    description: "Time of day (HH:mm:ss).",
    settingField: {
      type: "time",
      id: "time",
      label: "Time",
      default: "09:30",
    },
    columnSample: "09:30:00",
  },
  {
    type: "datetime",
    description: "UTC date and time (YYYY-MM-DDTHH:mm:ssZ).",
    settingField: {
      type: "datetime",
      id: "datetime",
      label: "Datetime",
      default: "2026-09-01 09:30",
    },
    columnSample: "2026-09-01T09:30:00Z",
  },
  {
    type: "object",
    description: "Nested fields stored as one object.",
    settingField: {
      type: "object",
      id: "object",
      label: "Object",
      default: { title: "Nested title", enabled: true },
      fields: [
        {
          type: "text",
          id: "title",
          label: "Nested title",
          default: "Nested title",
          required: true,
        },
        {
          type: "switch",
          id: "enabled",
          label: "Nested enabled",
          default: true,
        },
      ],
    },
    columnSample: { title: "Nested title", enabled: true },
  },
  {
    type: "array",
    description: "Sortable repeatable objects with item limits.",
    settingField: {
      type: "array",
      id: "list",
      label: "List",
      default: [{ id: "1", title: "First item", weight: 1 }],
      minItems: 1,
      maxItems: 4,
      items: {
        type: "object",
        fields: [
          {
            type: "text",
            id: "title",
            label: "Item title",
            default: "New item",
            required: true,
          },
          {
            type: "number",
            id: "weight",
            label: "Weight",
            default: 1,
            min: 1,
            max: 10,
          },
        ],
      },
    },
    columnSample: [
      { id: "1", title: "First item", weight: 1 },
      { id: "2", title: "Second item", weight: 2 },
    ],
  },
  {
    type: "tree",
    description: "Nested nodes sharing one field schema. Each sibling list stores ids 1, 2, 3 in order.",
    note: "The field itself is not localizable; nested text still follows its own rules.",
    settingField: {
      type: "tree",
      id: "tree",
      label: "Tree",
      default: [
        {
          id: "1",
          title: "Root",
          children: [{ id: "1", title: "Child", children: [] }],
        },
      ],
      fields: [
        {
          type: "text",
          id: "title",
          label: "Title",
          default: "New node",
          required: true,
        },
      ],
    },
    columnSample: [
      {
        id: "1",
        title: "Root",
        children: [{ id: "1", title: "Child", children: [] }],
      },
    ],
  },
  {
    type: "table",
    description: "Two-dimensional string table with fixed columns.",
    settingField: {
      type: "table",
      id: "table",
      label: "Table",
      default: [
        ["SKU-1", "Widget", "12"],
        ["SKU-2", "Gadget", "4"],
      ],
      columns: ["SKU", "Name", "Qty"],
    },
    columnSample: [
      ["SKU-1", "Widget", "12"],
      ["SKU-2", "Gadget", "4"],
    ],
  },
  {
    type: "json",
    description: "Arbitrary JSON leaf.",
    settingField: {
      type: "json",
      id: "json",
      label: "JSON",
      default: { enabled: true, tags: ["demo"] },
    },
    columnSample: { enabled: true, tags: ["demo"] },
  },
  {
    type: "price",
    description: "Amount with at most 2 decimal places. Currency is not stored.",
    settingField: {
      type: "price",
      id: "price",
      label: "Price",
      default: 12.99,
    },
    columnSample: 12.99,
  },
  {
    type: "link",
    description: "A direct href is stored without an asset. Custom link opens the asset selector on Link and can switch providers.",
    settingField: {
      type: "link",
      id: "link",
      label: "Link",
      default: null,
    },
    columnSample: demoModuleLink(demoEntryId),
  },
  {
    type: "links",
    description: "Multiple sortable links. Direct href values are stored without assets. Custom link opens the asset selector on Link and can switch providers. Module entries are limited to page modules.",
    settingField: {
      type: "links",
      id: "links",
      label: "Links",
      default: [{ reference: formatAssetReference(cmsLinkAssetType), id: demoLinkId, target: "_self" }],
      maxItems: 4,
    },
    columnSample: [
      demoModuleLink(demoEntryId),
      { reference: formatAssetReference(cmsLinkAssetType), id: demoLinkId, target: "_self" },
    ],
  },
  ...cmsAssetTypes.map(
    (type): TypeDemo => ({
      type,
      description: t("Single {type} asset reference.", { type: type }),
      settingField: {
        type,
        id: type,
        label: type[0].toUpperCase() + type.slice(1),
        default: null,
      },
      columnSample: demoAssetColumn(type),
    }),
  ),
  ...assetListDemos.map(
    ([type, resource]): TypeDemo => ({
      type,
      description: t("Sortable {type} asset references.", { type: type }),
      settingField: {
        type,
        id: type,
        label: type[0].toUpperCase() + type.slice(1),
        default: [],
        minItems: 0,
        maxItems: 4,
      },
      columnSample: demoAssetColumn(resource, true),
    }),
  ),
  {
    type: "module",
    description: "Single entry from the page module. The home page is selected.",
    settingField: {
      type: "module",
      id: "module",
      label: "Module",
      default: demoHomeEntry,
      reference: DEMO_MODULE_REFERENCE,
    },
    columnSample: demoHomeEntry,
  },
  {
    type: "modules",
    description: "Sortable entries from the page module. The home page is selected.",
    settingField: {
      type: "modules",
      id: "modules",
      label: "Modules",
      default: [demoHomeEntry],
      reference: DEMO_MODULE_REFERENCE,
      maxItems: 4,
    },
    columnSample: [demoHomeEntry],
  },
];

const missingCmsSettingTypes = cmsSettingTypes.filter(
  (type) => !typeDemos.some((demo) => demo.type === type),
);
if (missingCmsSettingTypes.length > 0) {
  throw new Error(`cms-form-demo missing types: ${missingCmsSettingTypes.join(", ")}`);
}

function demoFilterable(type: string) {
  return isCmsQuerySupportedType(type);
}

function capabilityBadges(type: string) {
  if (!getFieldStorage(type as FieldType)) return [];

  const capabilities = getFieldCapabilities(type as FieldType);
  return [
    capabilities.filterable ? "filterable" : null,
    capabilities.sortable ? "sortable" : null,
    capabilities.aggregatable ? "aggregatable" : null,
    capabilities.localizable ? "localizable" : null,
    capabilities.searchable ? "searchable" : null,
  ].filter((item): item is string => Boolean(item));
}

type DemoFilterControl = ModuleEntryOptionSchema["filters"][number]["control"];

type DemoFilterScalar = Exclude<CmsSettingType, CmsResourceValueTypeName>;

const scalarDemoFilterControl = {
  switch: "select",
  select: "select",
  number: "range",
  slider: "range",
  point: "input",
  points: "input",
  price: "range",
  date: "date",
  time: "time",
  datetime: "datetime",
  color: "color",
  text: "input",
  textarea: "input",
  markdown: "input",
  html: "input",
  rich: "input",
  code: "input",
  object: "input",
  array: "input",
  tree: "input",
  table: "input",
  json: "input",
  link: "input",
  links: "input",
  paragraph: "input",
} satisfies Record<DemoFilterScalar, DemoFilterControl>;

function demoFilterControlRecord(): Record<CmsSettingType, DemoFilterControl> {
  const record = {} as Record<CmsSettingType, DemoFilterControl>;
  for (const type of cmsSettingTypes) {
    if (type !== "paragraph" && cmsValueTypeResources[type]) record[type] = cmsValueTypeResources[type];
    else record[type] = scalarDemoFilterControl[type as DemoFilterScalar];
  }
  return record;
}

const demoFilterControl = demoFilterControlRecord();

function resolveFilterControl(type: string): DemoFilterControl {
  return (cmsSettingTypes as readonly string[]).includes(type) ? demoFilterControl[type as CmsSettingType] : "input";
}

const walkColumnChildren = {
  object: (field: SettingField) => field.fields,
  tree: (field: SettingField) => field.fields,
  array: (field: SettingField) => field.items?.fields ?? (field.itemValue ? [field.itemValue] : undefined),
} satisfies Record<CmsBranchValueType, (field: SettingField) => SettingField[] | undefined>;

const walkColumnLabels = {
  object: (field: SettingField) => field.label,
  tree: (field: SettingField) => field.label,
  array: (field: SettingField) => `${field.label} 1`,
} satisfies Record<CmsBranchValueType, (field: SettingField) => string>;

function columnWalk(type: string): CmsBranchValueType | undefined {
  if (!(cmsValueTypeNames as readonly string[]).includes(type)) return undefined;
  const walk = cmsValueTypeShape(type as CmsValueTypeName).walk;
  return walk === "none" ? undefined : walk;
}

function columnItemFields(field: SettingField) {
  const walk = columnWalk(field.type);
  return walk ? walkColumnChildren[walk](field) : undefined;
}

function columnSummaryLabel(field: SettingField) {
  const walk = columnWalk(field.type);
  return walk ? walkColumnLabels[walk](field) : undefined;
}

function buildDemoFilterSchema(
  type: string,
  settingField: SettingField,
): ModuleEntryOptionSchema | undefined {
  if (!demoFilterable(type)) return undefined;
  const capabilities = getFieldCapabilities(type as FieldType);
  if (!capabilities.filterable) return undefined;
  return {
    module: {
      id: DEMO_MODULE_ID,
      key: DEMO_MODULE_KEY,
      name: "Demo",
      type: "model",
    },
    searchable: true,
    summary: { title: [], image: [] },
    columns: [],
    fields: [],
    filters: [
      {
        key: "value",
        label: settingField.label,
        type,
        order: 0,
        control: resolveFilterControl(type),
        operators: [...capabilities.queryOperators],
        ...(type === "select" && Array.isArray(settingField.options) && settingField.options.length
          ? { options: settingField.options }
          : {}),
        ...(fieldReferencesModule(type)
          ? { referenceModuleId: DEMO_MODULE_ID }
          : {}),
      },
    ],
  };
}

function TypeDescriptionCell({ demo }: { demo: TypeDemo }) {
  const metaType = demo.type;
  const storage = getFieldStorage(metaType as FieldType);
  const badges = capabilityBadges(demo.type);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <code className="text-sm font-medium">{demo.type}</code>
      <p className="text-sm text-muted-foreground">{t(demo.description)}</p>
      {storage ? (
        <p className="text-xs text-muted-foreground">
          <code className="text-xs">{storage.storageType}</code>
          {storage.repeatable ? t("· repeatable") : ""}
          {`: ${t(storage.valueShape)}`}
        </p>
      ) : null}
      {badges.length ? (
        <div className="flex flex-wrap gap-1">
          {badges.map((badge) => (
            <Badge key={badge} variant="secondary">
              {badge}
            </Badge>
          ))}
        </div>
      ) : null}
      {demo.note ? (
        <p className="text-xs text-muted-foreground">{t(demo.note)}</p>
      ) : null}
    </div>
  );
}

function ContentFormCell({
  demo,
  siteId,
}: {
  demo: TypeDemo;
  siteId?: string;
}) {
  const cmsFormTypes = useCmsFormTypeRegistry();
  const field = useMemo(
    () => ({ ...demo.settingField, description: undefined }),
    [demo.settingField],
  );
  const fields = useMemo(
    () => toCmsFormFields([field], cmsFormTypes),
    [field, cmsFormTypes],
  );
  const defaultValues = useMemo(
    () => ({ [field.id]: structuredClone(field.default) }),
    [field],
  );
  const settingValidation = useCmsSettingValidation([field]);
  return (
    <AppForm
      key={siteId || "no-site"}
      defaultValues={defaultValues}
      fields={fields}
      controls={themeSettingFormControls}
      {...settingValidation}
      layout={{ columns: 1, maxWidth: "full" }}
      className="gap-3"
      fieldsClassName="gap-3"
    />
  );
}

const keywordSearchField = {
  name: "keyword",
  label: "Keyword",
  type: "input",
  placeholder: "Search id or field text",
} as const satisfies FormFieldSchema;

function FilterFormCell({
  demo,
  siteId,
}: {
  demo: TypeDemo;
  siteId?: string;
}) {
  if (demo.type === "paragraph") return null;
  const searchable = getFieldCapabilities(demo.type as FieldType).searchable;
  const schema = useMemo(
    () => buildDemoFilterSchema(demo.type, demo.settingField),
    [demo.settingField, demo.type],
  );
  const fields = useMemo(() => {
    const filters = schema
      ? createCmsQueryFilterFields(schema, demoModuleKeyById).filter(
          (field) =>
            "name" in field &&
            field.name !== "keyword" &&
            field.name !== "status" &&
            field.name !== "pagePath" &&
            field.name !== "templateKey",
        )
      : [];
    return filters.length > 0 ? filters : searchable ? [keywordSearchField] : [];
  }, [schema, searchable]);
  const defaultValues = useMemo(() => {
    if (schema) return createCmsQueryFilterDefaults(schema);
    return searchable ? { keyword: "" } : {};
  }, [schema, searchable]);

  if (fields.length === 0) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  return (
    <AppForm
      key={siteId || "no-site"}
      defaultValues={defaultValues}
      fields={fields as FormFieldSchema[]}
      layout={{ columns: 1, maxWidth: "full" }}
      className="gap-3"
      fieldsClassName="gap-3"
    />
  );
}

function TypeDemoRow({
  demo,
  siteId,
  labels,
  images,
  assets,
  previews,
}: {
  demo: TypeDemo;
  siteId?: string;
  labels?: ReadonlyMap<string, string>;
  images?: ReadonlyMap<string, string>;
  assets?: ReadonlyMap<string, CmsResolvedEditorResource>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const fieldExpression = Boolean(demo.settingField.fieldModules);
  return (
    <TableRow className="align-top hover:bg-transparent">
      <TableCell className="align-top min-w-[16rem] max-w-[22rem] py-4">
        <TypeDescriptionCell demo={demo} />
      </TableCell>
      <TableCell className="align-top min-w-[16rem] max-w-[22rem] py-4">
        {fieldExpression ? <span className="text-sm text-muted-foreground">—</span> : <ModuleEntryColumnValue
          type={demo.type}
          value={demo.columnSample}
          fields={columnItemFields(demo.settingField)}
          summaryLabel={columnSummaryLabel(demo.settingField)}
          labels={labels}
          images={images}
          assets={assets}
          previews={previews}
        />}
      </TableCell>
      <TableCell className="align-top min-w-[18rem] py-4">
        <ContentFormCell demo={demo} siteId={siteId} />
      </TableCell>
      <TableCell className="align-top min-w-[14rem] py-4">
        {fieldExpression ? <span className="text-sm text-muted-foreground">—</span> : <FilterFormCell demo={demo} siteId={siteId} />}
      </TableCell>
    </TableRow>
  );
}

export function CmsFormDemo() {
  const { activeSiteId } = useCmsSite();
  const cmsFormTypes = useCmsFormTypeRegistry();
  const siteId = activeSiteId || undefined;
  const demos = useMemo(
    () => typeDemos.filter((demo) => cmsFormTypes.mappers[demo.settingField.type]),
    [cmsFormTypes],
  );
  const columnSamples = useMemo(
    () => demos.map((demo) => demo.columnSample),
    [demos],
  );
  const resolved = useCmsColumnLabels(columnSamples);
  const labels = useMemo(() => {
    const merged = new Map(demoColumnLabels);
    for (const [key, label] of resolved.labels) merged.set(key, label);
    return merged;
  }, [resolved.labels]);
  const images = useMemo(() => {
    const merged = new Map(demoColumnImages);
    for (const [key, url] of resolved.images) merged.set(key, url);
    return merged;
  }, [resolved.images]);
  const previews = useMemo(() => {
    const merged = new Map(demoColumnPreviews);
    for (const [key, preview] of resolved.previews) merged.set(key, preview);
    return merged;
  }, [resolved.previews]);

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("CMS type matrix")}</CardTitle>
        <CardDescription>{t("One built-in type per row. Paragraph is rendered only in the content form; the list column and the filter control stay empty. Columns compare description, list-column display, content form control, and query-side filter control from isCmsQuerySupportedType. Asset, link, module, and survey columns use the same icon, title, and secondary line as the content form. Sample titles and that line stay in place when the active site has no matching record; a live resolve still wins. Extra values show as a count. Object, array, and tree columns show the first item with the same summary as the content form, and count the rest. Rich columns extract node text, not JSON. Color filters use the same solid or gradient color picker as the content form. Spacing columns put left and right on one line, then top and bottom. Spacing filters are a text input. html, rich, json, object, array, and tree have no field operator, so the query column shows one Keyword box. Module, asset, and survey filters use select chrome. Survey content fields and filters open a selector sheet. Selectors use the active site.")}</CardDescription>
      </CardHeader>
      <CardContent className="min-w-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-[16rem]">{t("Description")}</TableHead>
              <TableHead className="min-w-[16rem]">{t("Column display")}</TableHead>
              <TableHead className="min-w-[18rem]">{t("Content form control")}</TableHead>
              <TableHead className="min-w-[14rem]">{t("Filter form control")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {demos.map((demo) => (
              <TypeDemoRow
                key={demo.type}
                demo={demo}
                siteId={siteId}
                labels={labels}
                images={images}
                assets={resolved.assets}
                previews={previews}
              />
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
