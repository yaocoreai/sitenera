import { markdownDemoSource } from "./markdown-demo-source";
import { useState, type ReactNode } from "react";
import type { FieldValues } from "react-hook-form";
import { RotateCcw, Save } from "lucide-react";

import { AppForm } from "@admin/common/form/form";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import type {
  AppFormAction,
  FormArrayControlProps,
  FormFieldSchema,
  FormObjectControlProps,
  FormObjectValue,
  FormTreeControlProps,
} from "@admin/common/form/types";
import { storageFormControls, type FileItem } from "@admin/features/internal/storage/public";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import { t } from "@admin/common/i18n";


const statusOptions = [
  { label: "Draft", value: "draft" },
  { label: "Published", value: "published" },
  { label: "Archived", value: "archived" },
];

const tagOptions = [
  { label: "Product", value: "product" },
  { label: "Docs", value: "docs" },
  { label: "Internal", value: "internal" },
];

const cascaderOptions = [
  {
    label: "Asia",
    value: "asia",
    children: [
      { label: "China", value: "cn" },
      { label: "Japan", value: "jp" },
    ],
  },
  {
    label: "Europe",
    value: "europe",
    children: [
      { label: "Germany", value: "de" },
      { label: "France", value: "fr" },
    ],
  },
];

const treeSelectOptions = [
  {
    label: "Content",
    value: "content",
    children: [
      { label: "Articles", value: "articles" },
      { label: "Pages", value: "pages" },
    ],
  },
  {
    label: "Media",
    value: "media",
    children: [
      { label: "Images", value: "images" },
      { label: "Videos", value: "videos" },
    ],
  },
];

const objectProps = {
  columns: 1,
  summary: (value: FormObjectValue) => ({
    title: typeof value.title === "string" ? value.title : "Profile",
    description:
      typeof value.role === "string" ? value.role : "Nested object value",
  }),
  fields: [
    {
      name: "title",
      label: "Title",
      type: "input",
      required: true,
      props: { maxLength: 40 },
    },
    {
      name: "role",
      label: "Role",
      type: "select",
      options: [
        { label: "Editor", value: "editor" },
        { label: "Viewer", value: "viewer" },
      ],
    },
    {
      name: "contact",
      label: "Contact",
      type: "object",
      props: {
        columns: 1,
        summary: (value: FormObjectValue) => ({
          title:
            typeof value.email === "string" && value.email
              ? value.email
              : "Contact",
        }),
        fields: [
          {
            name: "email",
            label: "Email",
            type: "input",
            props: { maxLength: 80 },
          },
        ],
      },
    },
  ],
} satisfies FormObjectControlProps;

const arrayProps = {
  columns: 1,
  limit: 4,
  sortable: true,
  itemLabel: "Item",
  defaultValue: { title: "New item", weight: 1, note: { text: "" } },
  summary: (value: FormObjectValue) => ({
    title: typeof value.title === "string" ? value.title : "Untitled item",
    description:
      typeof value.weight === "number" ? t("Weight {weight}", { weight: value.weight }) : undefined,
  }),
  fields: [
    {
      name: "title",
      label: "Title",
      type: "input",
      required: true,
    },
    {
      name: "weight",
      label: "Weight",
      type: "number",
      props: { min: 1, max: 10, step: 1 },
    },
    {
      name: "note",
      label: "Note",
      type: "object",
      props: {
        columns: 1,
        summary: (value: FormObjectValue) => ({
          title:
            typeof value.text === "string" && value.text
              ? value.text
              : "Note",
        }),
        fields: [
          {
            name: "text",
            label: "Text",
            type: "textarea",
            props: { maxLength: 120 },
          },
        ],
      },
    },
  ],
} satisfies FormArrayControlProps;

const treeProps = {
  editorColumns: 1,
  sortable: true,
  itemLabel: "Node",
  idKey: "id",
  defaultValue: { label: "New node", note: { text: "" } },
  summary: (value: FormObjectValue) => ({
    title: typeof value.label === "string" ? value.label : "Untitled node",
  }),
  fields: [
    {
      name: "label",
      label: "Label",
      type: "input",
      required: true,
    },
    {
      name: "note",
      label: "Note",
      type: "object",
      props: {
        columns: 1,
        summary: (value: FormObjectValue) => ({
          title:
            typeof value.text === "string" && value.text
              ? value.text
              : "Note",
        }),
        fields: [
          {
            name: "text",
            label: "Text",
            type: "textarea",
            props: { maxLength: 120 },
          },
        ],
      },
    },
  ],
} satisfies FormTreeControlProps;

const formActions: AppFormAction[] = [
  {
    key: "reset",
    label: "Reset",
    type: "reset",
    variant: "outline",
    icon: <RotateCcw />,
  },
  {
    key: "save",
    label: "Save demo",
    type: "submit",
    icon: <Save />,
  },
];

const storageProps = {
  allowManage: true,
  visibility: "all" as const,
  deliveryPathConflict: "random-suffix" as const,
};

type RichTextNode = {
  type: string;
  props?: Record<string, unknown>;
  content?: Array<{ type: "text"; text: string; styles: Record<string, never> }>;
  children?: [];
};

type DisplayValues = {
  displayTitle: string;
  title: string;
  status: string;
  enabled: boolean;
};

type TextValues = {
  title: string;
  password: string;
  quantity: number;
  summary: string;
  code: string;
  markdown: string;
  structuredCode: { language: string; content: string };
  richtext: RichTextNode[];
  html: string;
};

type ChoiceValues = {
  status: string;
  tags: string[];
  region: string;
  category: string;
  visibility: string;
  features: string[];
  enabled: boolean;
  published: boolean;
};

type RangeValues = {
  priority: number;
  scoreRange: [number, number];
  quantityRange: [number, number];
  publishDate: string;
  campaignRange: [string, string];
  publishAt: string;
  eventWindow: [string, string];
  remindAt: string;
  businessHours: [string, string];
  accent: string;
};

type StructuredValues = {
  profile: { title: string; role: string; contact: { email: string } };
  items: Array<{ title: string; weight: number; note: { text: string } }>;
  navigation: Array<{
    id: string;
    label: string;
    note: { text: string };
    children?: Array<{ id: string; label: string; note: { text: string } }>;
  }>;
  attachment: null;
  storageFile: FileItem | null;
  storageFiles: FileItem[];
};

type StepValues = {
  name: string;
  confirmed: boolean;
};

type TagValues = {
  note: string;
  priority: string;
};

const displayDefaults: DisplayValues = {
  displayTitle: "Sitenera AppForm",
  title: "Sitenera",
  status: "draft",
  enabled: true,
};

const textDefaults: TextValues = {
  title: "Sitenera",
  password: "demo-secret",
  quantity: 12,
  summary: "A configuration-driven administration form.",
  markdown: markdownDemoSource,
  code: '{\n  "enabled": true\n}',
  structuredCode: {
    language: "typescript",
    content: "export const demo = true;\n",
  },
  richtext: [
    {
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "Rich text content", styles: {} }],
      children: [],
    },
  ],
  html: "<p>HTML content edited with TipTap.</p>",
};

const choiceDefaults: ChoiceValues = {
  status: "draft",
  tags: ["product", "docs"],
  region: "cn",
  category: "articles",
  visibility: "public",
  features: ["search", "comments"],
  enabled: true,
  published: false,
};

const rangeDefaults: RangeValues = {
  priority: 40,
  scoreRange: [20, 80],
  quantityRange: [4, 18],
  publishDate: "2026-09-01",
  campaignRange: ["2026-09-01", "2026-09-30"],
  publishAt: "2026-09-01T09:30:42Z",
  eventWindow: ["2026-09-01 09:00", "2026-09-01T18:00:15Z"],
  remindAt: "09:30",
  businessHours: ["09:00", "18:00"],
  accent: "#2563eb",
};

const structuredDefaults: StructuredValues = {
  profile: {
    title: "Primary profile",
    role: "editor",
    contact: { email: "editor@sitenera.dev" },
  },
  items: [{ title: "First item", weight: 1, note: { text: "Ready to publish." } }],
  navigation: [
    {
      id: "1",
      label: "Home",
      note: { text: "Landing" },
      children: [{ id: "1", label: "Docs", note: { text: "" } }],
    },
  ],
  attachment: null,
  storageFile: null,
  storageFiles: [],
};

const stepDefaults: StepValues = {
  name: "Launch checklist",
  confirmed: false,
};

const tagDefaults: TagValues = {
  note: "Tag group switches the visible field set.",
  priority: "normal",
};

function asProps(value: object) {
  return value as unknown as Record<string, unknown>;
}

function DemoSection({
  title,
  description,
  values,
  children,
}: {
  title: string;
  description: string;
  values: unknown;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {children}
        <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs leading-relaxed">
          {JSON.stringify(values, null, 2)}
        </pre>
      </CardContent>
    </Card>
  );
}

function useDemoState<TValues extends FieldValues>(initial: TValues) {
  const [values, setValues] = useState<TValues>(() => structuredClone(initial));
  return {
    values,
    formProps: {
      defaultValues: initial,
      actions: formActions as AppFormAction<TValues>[],
      layout: { columns: { base: 1, md: 2 } as const, maxWidth: "full" as const },
      onReset: (next: TValues) => setValues(structuredClone(next)),
      onValuesChange: (next: TValues) => setValues(structuredClone(next)),
      onSubmit: async (next: TValues) => setValues(structuredClone(next)),
    },
  };
}

function DisplayDemo() {
  const { values, formProps } = useDemoState(displayDefaults);
  const fields: FormFieldSchema<DisplayValues>[] = [
    {
      type: "heading",
      label: "Display controls",
      description: "Layout helpers. They do not collect their own stored value.",
      props: { size: "md" },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "alert",
      label: "Alert",
      description: "Inline notice for guidance.",
      props: { variant: "info" },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "divider",
      label: "Section",
      columnSpan: { base: 1, md: 2 },
    },
    {
      name: "displayTitle",
      label: "Bound display",
      type: "display",
      description: "Shows the current field value.",
    },
    {
      type: "display",
      label: "Derived display",
      description: "Shows a value computed from the whole form.",
      props: {
        render: (current: DisplayValues) =>
          `${current.title} · ${current.status} · ${current.enabled ? "enabled" : "disabled"}`,
      },
    },
    {
      type: "input",
      name: "title",
      label: "Title",
      description: "Edit this to update the derived display.",
    },
    {
      type: "select",
      name: "status",
      label: "Status",
      options: statusOptions,
    },
    {
      type: "select",
      name: "enabled",
      label: "Enabled",
      options: [...booleanSelectOptions],
      props: { valueType: "boolean" },
    },
  ];

  return (
    <DemoSection
      title={t("Display")}
      description={t("Heading, alert, divider, and read-only display.")}
      values={values}
    >
      <AppForm<DisplayValues> {...formProps} fields={fields} />
    </DemoSection>
  );
}

function TextDemo() {
  const { values, formProps } = useDemoState(textDefaults);
  const fields: FormFieldSchema<TextValues>[] = [
    {
      type: "input",
      name: "title",
      label: "Input",
      required: true,
      props: { maxLength: 80 },
    },
    {
      type: "password",
      name: "password",
      label: "Password",
    },
    {
      type: "number",
      name: "quantity",
      label: "Number",
      props: { min: 0, max: 100, step: 1, unit: "pcs" },
    },
    {
      type: "textarea",
      name: "summary",
      label: "Textarea",
      props: { maxLength: 240 },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "code",
      name: "code",
      label: "Code",
      props: { language: "json", minHeight: 180 },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "code",
      name: "structuredCode",
      label: "Structured code",
      description: "Stores a language and content object.",
      props: {
        structured: true,
        languages: ["typescript", "javascript", "json"],
        minHeight: 180,
      },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "markdown",
      name: "markdown",
      label: "Markdown",
      description: "Markdown and Mermaid diagrams with edit and preview modes, plus a syntax guide.",
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "richtext",
      name: "richtext",
      label: "Rich text",
      props: { height: 220 },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "tiptap",
      name: "html",
      label: "TipTap HTML",
      props: { height: 220 },
      columnSpan: { base: 1, md: 2 },
    },
  ];

  return (
    <DemoSection
      title={t("Text")}
      description={t("Single-line, multi-line, code, and rich editors.")}
      values={values}
    >
      <AppForm<TextValues> {...formProps} fields={fields} />
    </DemoSection>
  );
}

function ChoiceDemo() {
  const { values, formProps } = useDemoState(choiceDefaults);
  const fields: FormFieldSchema<ChoiceValues>[] = [
    {
      type: "select",
      name: "status",
      label: "Select",
      options: statusOptions,
    },
    {
      type: "autocomplete",
      name: "tags",
      label: "Autocomplete",
      options: tagOptions,
      props: { multiple: true, emitValueOnly: true },
    },
    {
      type: "cascader",
      name: "region",
      label: "Cascader",
      options: cascaderOptions,
    },
    {
      type: "tree-select",
      name: "category",
      label: "Tree select",
      options: treeSelectOptions,
    },
    {
      type: "radio",
      name: "visibility",
      label: "Radio",
      options: [
        { label: "Public", value: "public", description: "Visible to everyone." },
        { label: "Private", value: "private", description: "Restricted access." },
      ],
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "checkbox",
      name: "features",
      label: "Checkbox",
      options: [
        { label: "Search", value: "search" },
        { label: "Comments", value: "comments" },
        { label: "Analytics", value: "analytics" },
      ],
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "select",
      name: "enabled",
      label: "Boolean select",
      description: "Yes/No select. The stored value stays boolean.",
      options: [...booleanSelectOptions],
      props: { valueType: "boolean" },
    },
    {
      type: "switch",
      name: "published",
      label: "Switch",
      description: "On/off switch. This is not the CMS switch value type.",
    },
  ];

  return (
    <DemoSection
      title={t("Choice")}
      description={t("Single-value and multi-value pickers, plus boolean select and switch.")}
      values={values}
    >
      <AppForm<ChoiceValues> {...formProps} fields={fields} />
    </DemoSection>
  );
}

function RangeDemo() {
  const { values, formProps } = useDemoState(rangeDefaults);
  const fields: FormFieldSchema<RangeValues>[] = [
    {
      type: "slider",
      name: "priority",
      label: "Slider",
      props: { min: 0, max: 100, step: 5, unit: "%" },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "slider-range",
      name: "scoreRange",
      label: "Slider range",
      props: { min: 0, max: 100, step: 5 },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "number-range",
      name: "quantityRange",
      label: "Number range",
      props: { min: 0, max: 100, step: 1, unit: "pcs" },
      columnSpan: { base: 1, md: 2 },
    },
    { type: "date-picker", name: "publishDate", label: "Date" },
    { type: "date-range-picker", name: "campaignRange", label: "Date range" },
    { type: "datetime-picker", name: "publishAt", label: "Datetime" },
    { type: "datetime-range-picker", name: "eventWindow", label: "Datetime range" },
    { type: "time-picker", name: "remindAt", label: "Time" },
    { type: "time-range-picker", name: "businessHours", label: "Time range" },
    { type: "color-picker", name: "accent", label: "Color" },
  ];

  return (
    <DemoSection
      title={t("Range and time")}
      description={t("Sliders, dates, times, and color.")}
      values={values}
    >
      <AppForm<RangeValues> {...formProps} fields={fields} />
    </DemoSection>
  );
}

function StructuredDemo() {
  const { values, formProps } = useDemoState(structuredDefaults);
  const fields: FormFieldSchema<StructuredValues>[] = [
    {
      type: "object",
      name: "profile",
      label: "Object",
      description: "Nested fields stored as one object. Contact opens another sheet.",
      props: asProps(objectProps),
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "array",
      name: "items",
      label: "Array",
      description: "Sortable items. Note opens another sheet.",
      props: asProps(arrayProps),
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "tree",
      name: "navigation",
      label: "Tree",
      description: "Recursive nodes with add, edit, and reorder.",
      props: asProps(treeProps),
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "upload",
      name: "attachment",
      label: "Upload",
      description: "Local file selection.",
      props: { multiple: false, accept: "image/*,application/pdf", maxFiles: 1 },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "file-selector",
      name: "storageFile",
      label: "File selector",
      description: "One Storage file. Starts on the Public mount.",
      props: { ...storageProps, mode: "files", multiple: false },
      columnSpan: { base: 1, md: 2 },
    },
    {
      type: "file-selector",
      name: "storageFiles",
      label: "File selector, multiple",
      description: "Several Storage files shown as cards.",
      props: { ...storageProps, mode: "cards", multiple: true },
      columnSpan: { base: 1, md: 2 },
    },
  ];

  return (
    <DemoSection
      title={t("Structured")}
      description={t("Object, array, tree, local upload, and the Storage file selector.")}
      values={values}
    >
      <AppForm<StructuredValues>
        {...formProps}
        fields={fields}
        controls={storageFormControls.controls}
      />
    </DemoSection>
  );
}

function StepDemo() {
  const { values, formProps } = useDemoState(stepDefaults);
  const fields: FormFieldSchema<StepValues>[] = [
    {
      key: "step-group-demo",
      type: "step-group",
      defaultValue: "basics",
      options: [
        { label: "Basics", value: "basics", description: "Name the step." },
        { label: "Confirm", value: "confirm", description: "Finish the flow." },
      ],
    },
    {
      type: "input",
      name: "name",
      label: "Name",
      required: true,
      group: "basics",
    },
    {
      type: "switch",
      name: "confirmed",
      label: "Confirmed",
      group: "confirm",
    },
  ];

  return (
    <DemoSection
      title={t("Step group")}
      description={t("One group controller per form. Steps show the current and completed state.")}
      values={values}
    >
      <AppForm<StepValues>
        {...formProps}
        fields={fields}
        layout={{ columns: 1, maxWidth: "full" }}
      />
    </DemoSection>
  );
}

function TagDemo() {
  const { values, formProps } = useDemoState(tagDefaults);
  const fields: FormFieldSchema<TagValues>[] = [
    {
      key: "tag-group-demo",
      type: "tag-group",
      defaultValue: "content",
      options: [
        { label: "Content", value: "content" },
        { label: "Priority", value: "priority" },
      ],
    },
    {
      type: "textarea",
      name: "note",
      label: "Note",
      group: "content",
      props: { maxLength: 160 },
    },
    {
      type: "select",
      name: "priority",
      label: "Priority",
      group: "priority",
      options: [
        { label: "Low", value: "low" },
        { label: "Normal", value: "normal" },
        { label: "High", value: "high" },
      ],
    },
  ];

  return (
    <DemoSection
      title={t("Tag group")}
      description={t("Badge-style group controller. A form can declare only one group controller.")}
      values={values}
    >
      <AppForm<TagValues>
        {...formProps}
        fields={fields}
        layout={{ columns: 1, maxWidth: "full" }}
      />
    </DemoSection>
  );
}

export function FormDemo() {
  return (
    <div className="flex flex-col gap-6">
      <DisplayDemo />
      <TextDemo />
      <ChoiceDemo />
      <RangeDemo />
      <StructuredDemo />
      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
        <StepDemo />
        <TagDemo />
      </div>
    </div>
  );
}
