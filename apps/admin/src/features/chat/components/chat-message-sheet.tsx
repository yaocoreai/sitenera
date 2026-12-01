import { AppForm } from "@admin/common/form/form";
import { useMemo, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { chatApi, type ChatLibraryRow } from "@admin/api/modules/chat";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { formatAssetReference } from "@admin/features/cms/public";
import {
  chatFormFieldTypeLabel,
  chatFormFieldTypes,
  chatKnowledgeTypeOptions,
  chatKnowledgeTypes,
  chatLibraryKindOptions,
  chatLibraryKinds,
  chatMessagesQueryKey,
  chatMessageTypeOptions,
  chatMessageTypes,
  chatSocialKinds,
  hasChatKeywords,
  toErrorMessage,
  type ChatKnowledgeType,
  type ChatLibraryKind,
  type ChatMessageType,
} from "../lib/chat";
import { t, msg } from "@admin/common/i18n";


const optionSchema = z.object({
  label: z.string().trim().min(1, msg("Enter a label")).max(40, msg("Use at most 40 characters")),
});

const fieldSchema = z.object({
  label: z.string().trim().min(1, msg("Enter a label")).max(80, msg("Use at most 80 characters")),
  placeholder: z.string().max(80),
  type: z.enum(chatFormFieldTypes),
  options: z.array(optionSchema),
});

const assetSchema = z.object({
  reference: z.string().min(1),
  id: z.string().uuid(),
}).nullable();

const linkSchema = z.object({
  reference: z.string(),
  id: z.string(),
  target: z.enum(["_self", "_blank"]),
}).nullable();

const schema = z.object({
  remark: z.string().trim().max(500, msg("Use at most 500 characters")),
  prompt: z.string().trim().max(4_000, msg("Use at most 4000 characters")),
  keywords: z.string().trim().min(1, msg("Enter keywords")).max(800).refine(hasChatKeywords, msg("Enter at least one keyword")),
  kind: z.enum(chatLibraryKinds),
  type: z.enum(chatMessageTypes),
  knowledgeType: z.enum(chatKnowledgeTypes),
  contentJson: z.string(),
  text: z.string().max(4_000),
  answerPrompt: z.string().max(400),
  asset: assetSchema,
  image: assetSchema,
  label: z.string().max(500),
  title: z.string().max(120),
  description: z.string().max(500),
  link: linkSchema,
  imageLink: linkSchema,
  socialKind: z.enum(chatSocialKinds),
  lineId: z.string().max(40),
  username: z.string().max(30),
  phone: z.string().max(15),
  webchatText: z.string().max(500),
  whatsappText: z.string().max(200),
  selection: z.enum(["single", "multiple"]),
  options: z.array(optionSchema),
  fields: z.array(fieldSchema),
  submit: z.string().max(80),
}).superRefine((values, ctx) => {
  if (values.kind === "knowledge") {
    const markdown = corpusText(values.contentJson);
    if (!markdown) {
      ctx.addIssue({ code: "custom", path: ["contentJson"], message: msg("Enter the markdown") });
    } else if (JSON.stringify(markdown).length > 16_383) {
      ctx.addIssue({ code: "custom", path: ["contentJson"], message: msg("Markdown is too long") });
    }
    return;
  }
  if (values.type === "text" && !values.text.trim()) {
    ctx.addIssue({ code: "custom", path: ["text"], message: msg("Enter the message text") });
  }
  if (values.type === "text" && values.text.trim().length > 4_000) {
    ctx.addIssue({ code: "custom", path: ["text"], message: msg("Use at most 4000 characters") });
  }
  if ((values.type === "choice" || values.type === "form") && !values.text.trim()) {
    ctx.addIssue({ code: "custom", path: ["text"], message: msg("Enter the message text") });
  }
  if ((values.type === "choice" || values.type === "form") && values.text.trim().length > 2_000) {
    ctx.addIssue({ code: "custom", path: ["text"], message: msg("Use at most 2000 characters") });
  }
  if (values.type === "image") {
    if (!values.image) ctx.addIssue({ code: "custom", path: ["image"], message: msg("Select an image") });
    if (values.imageLink && !isChatLink(values.imageLink)) {
      ctx.addIssue({ code: "custom", path: ["imageLink"], message: msg("Select a link") });
    }
  }
  if (values.type === "file") {
    if (!values.asset) ctx.addIssue({ code: "custom", path: ["asset"], message: msg("Select an asset") });
    if (!values.image) ctx.addIssue({ code: "custom", path: ["image"], message: msg("Select a cover image") });
  }
  if (values.type === "link" || values.type === "rich") {
    if (!values.image) ctx.addIssue({ code: "custom", path: ["image"], message: msg("Select a cover image") });
    if (!isChatLink(values.link)) ctx.addIssue({ code: "custom", path: ["link"], message: msg("Select a link") });
  }
  if (values.type === "link" && !values.description.trim()) {
    ctx.addIssue({ code: "custom", path: ["description"], message: msg("Enter a description") });
  }
  if (values.type === "rich") {
    if (!values.title.trim()) ctx.addIssue({ code: "custom", path: ["title"], message: msg("Enter a title") });
    if (values.title.trim().length > 120) ctx.addIssue({ code: "custom", path: ["title"], message: msg("Use at most 120 characters") });
    if (!values.description.trim()) ctx.addIssue({ code: "custom", path: ["description"], message: msg("Enter a description") });
  }
  if (values.type === "social") {
    if (!values.image) ctx.addIssue({ code: "custom", path: ["image"], message: msg("Select a cover image") });
    if (!values.title.trim()) ctx.addIssue({ code: "custom", path: ["title"], message: msg("Enter a title") });
    if (values.title.trim().length > 80) ctx.addIssue({ code: "custom", path: ["title"], message: msg("Use at most 80 characters") });
    if (!values.description.trim()) ctx.addIssue({ code: "custom", path: ["description"], message: msg("Enter a description") });
    if (values.socialKind === "line" && !/^[A-Za-z0-9._-]{1,40}$/.test(values.lineId.trim())) {
      ctx.addIssue({ code: "custom", path: ["lineId"], message: msg("Enter a LINE ID") });
    }
    if (values.socialKind === "instagram" && !/^[A-Za-z0-9._]{1,30}$/.test(values.username.trim())) {
      ctx.addIssue({ code: "custom", path: ["username"], message: msg("Enter a username") });
    }
    if (values.socialKind === "whatsapp" && !/^[1-9]\d{7,14}$/.test(values.phone.trim())) {
      ctx.addIssue({ code: "custom", path: ["phone"], message: msg("Enter a phone number with the country code, digits only") });
    }
    if (values.socialKind === "webchat" && !values.webchatText.trim()) {
      ctx.addIssue({ code: "custom", path: ["webchatText"], message: msg("Describe how to reach this chat") });
    }
    if ((values.socialKind === "line" || values.socialKind === "facebook" || values.socialKind === "instagram") && !isChatLink(values.link)) {
      ctx.addIssue({ code: "custom", path: ["link"], message: msg("Select a link") });
    }
  }
  if ((values.type === "choice" || values.type === "form") && values.answerPrompt.trim().length > 400) {
    ctx.addIssue({ code: "custom", path: ["answerPrompt"], message: msg("Use at most 400 characters") });
  }
  if (values.type === "choice") {
    if (values.options.length < 1 || values.options.length > 12) {
      ctx.addIssue({ code: "custom", path: ["options"], message: msg("Add 1 to 12 options") });
    }
    const optionLabels = new Set<string>();
    values.options.forEach((option, index) => {
      const label = option.label.trim();
      if (optionLabels.has(label)) {
        ctx.addIssue({ code: "custom", path: ["options", index, "label"], message: msg("Use a different label") });
      }
      optionLabels.add(label);
    });
  }
  if (values.type === "form") {
    if (values.fields.length < 1 || values.fields.length > 12) {
      ctx.addIssue({ code: "custom", path: ["fields"], message: msg("Add 1 to 12 fields") });
    }
    const labels = new Set<string>();
    values.fields.forEach((field, index) => {
      const label = field.label.trim();
      if (labels.has(label)) {
        ctx.addIssue({ code: "custom", path: ["fields", index, "label"], message: msg("Use a different label") });
      }
      labels.add(label);
      if (field.type !== "select") return;
      if (field.options.length < 1 || field.options.length > 12) {
        ctx.addIssue({ code: "custom", path: ["fields", index, "options"], message: msg("Add 1 to 12 options") });
      }
      const optionLabels = new Set<string>();
      field.options.forEach((option, optionIndex) => {
        const label = option.label.trim();
        if (optionLabels.has(label)) {
          ctx.addIssue({ code: "custom", path: ["fields", index, "options", optionIndex, "label"], message: msg("Use a different label") });
        }
        optionLabels.add(label);
      });
    });
  }
});

type Values = z.infer<typeof schema>;

const actions: AppFormAction<Values>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: "Save", type: "submit", loadingLabel: "Saving..." },
];

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  row?: ChatLibraryRow;
  /** Creates and saves this kind. Message pickers pass message so they cannot store knowledge. */
  fixedKind?: ChatLibraryKind;
  initialKind?: ChatLibraryKind;
  initialType?: ChatMessageType;
  onSaved?: (saved: { id: string; kind: ChatLibraryKind; type: string }) => void;
};

export function ChatMessageSheet({ open, onOpenChange, siteId, row, fixedKind, initialKind, initialType, onSaved }: Props) {
  const client = useQueryClient();
  const shown = useRef(row);
  if (open) shown.current = row;
  const visible = open ? row : shown.current;
  const mode = visible?.id ? "edit" : "create";
  const defaults = useMemo(
    () => messageDefaults(visible, initialType, fixedKind ?? initialKind),
    [fixedKind, initialKind, initialType, visible],
  );
  const fields = useMemo<FormFieldSchema<Values>[]>(() => messageFields(fixedKind), [fixedKind]);
  const save = useMutation({
    mutationFn: (values: Values) => {
      const kind = fixedKind ?? values.kind;
      const type = kind === "knowledge" ? values.knowledgeType : values.type;
      const content = kind === "knowledge" ? corpusText(values.contentJson) : messageContent(values);
      return chatApi.saveMessage({
        siteId,
        ...(visible?.id ? { id: visible.id } : {}),
        remark: values.remark,
        prompt: values.prompt,
        keywords: values.keywords,
        kind,
        type,
        content,
      });
    },
    onSuccess: async (_saved, values) => {
      const kind = fixedKind ?? values.kind;
      const created = kind === "knowledge" ? msg("Corpus created") : msg("Message created");
      const updated = kind === "knowledge" ? msg("Corpus updated") : msg("Message updated");
      toast.success(t(mode === "create" ? created : updated));
      await client.invalidateQueries({ queryKey: chatMessagesQueryKey(siteId) });
      await invalidateResolveCache(client, ["chat-message"]);
      onOpenChange(false);
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save message"))),
  });
  const messageOnly = fixedKind === "message";
  return (
    <PageSheet
      open={open}
      onOpenChange={onOpenChange}
      title={messageOnly ? (mode === "create" ? t("Add message") : t("Edit message")) : (mode === "create" ? t("Add entry") : t("Edit entry"))}
      description={messageOnly
        ? t("Remark, prompt, keywords, and the message the window can show.")
        : t("Remark, prompt, keywords, kind, type, and markdown. Corpus is text for the model.")}
      bodyClassName="px-4 pb-6"
    >
      <AppForm<Values>
        key={`${mode}:${visible?.id ?? "new"}:${visible?.updatedAt ?? ""}:${initialType ?? ""}:${fixedKind ?? initialKind ?? ""}`}
        schema={schema}
        defaultValues={defaults}
        fields={fields}
        actions={actions}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        disabled={save.isPending}
        onSubmit={async (values) => {
          const saved = await save.mutateAsync(values);
          const kind = fixedKind ?? values.kind;
          onSaved?.({ id: saved.id, kind, type: kind === "knowledge" ? values.knowledgeType : values.type });
        }}
      />
    </PageSheet>
  );
}

function messageFields(fixedKind?: ChatLibraryKind): FormFieldSchema<Values>[] {
  const kindField: FormFieldSchema<Values>[] = fixedKind ? [] : [{
    name: "kind",
    label: "Kind",
    type: "select",
    required: true,
    description: msg("Corpus is markdown for the model. Message is a card the window can show."),
    options: chatLibraryKindOptions(),
  }];
  return [
    { name: "remark", label: "Remark", type: "textarea", description: msg("A note for editors. Visitors do not see it.") },
    { name: "prompt", label: "Prompt", type: "textarea", description: msg("Guidance for the model. Visitors do not see it.") },
    { name: "keywords", label: "Keywords", type: "textarea", required: true, description: msg("Use the site language. Separate words with spaces or commas.") },
    ...kindField,
    {
      name: "type",
      label: "Type",
      type: "select",
      required: true,
      options: chatMessageTypeOptions(),
      visibleWhen: (values) => values.kind === "message",
    },
    {
      name: "knowledgeType",
      label: "Type",
      type: "select",
      required: true,
      options: chatKnowledgeTypeOptions(),
      visibleWhen: (values) => values.kind === "knowledge",
    },
    {
      name: "contentJson",
      label: msg("Content"),
      type: "code",
      description: msg("Markdown for the model. Visitors do not see it."),
      props: { language: "markdown", minHeight: 240, wordWrap: true },
      visibleWhen: (values) => values.kind === "knowledge" && values.knowledgeType === "corpus",
    },
    {
      name: "text",
      label: msg("Text"),
      type: "textarea",
      visibleWhen: (values) => values.kind === "message" && (values.type === "text" || values.type === "choice" || values.type === "form"),
    },
    {
      name: "answerPrompt",
      label: msg("Answer prompt"),
      type: "textarea",
      description: msg("Tells the model how to handle the visitor's answer."),
      visibleWhen: (values) => values.kind === "message" && (values.type === "choice" || values.type === "form"),
    },
    {
      name: "image",
      label: msg("Image"),
      type: "cms-asset",
      props: { resourceType: "image" },
      visibleWhen: (values) => values.kind === "message" && (values.type === "image" || values.type === "file" || values.type === "link" || values.type === "rich" || values.type === "social"),
    },
    {
      name: "imageLink",
      label: "Link",
      type: "cms-link",
      description: msg("Optional. The image opens this link in a new window."),
      visibleWhen: (values) => values.kind === "message" && values.type === "image",
    },
    {
      name: "asset",
      label: msg("File"),
      type: "cms-asset",
      description: msg("The file beside the cover."),
      visibleWhen: (values) => values.kind === "message" && values.type === "file",
    },
    {
      name: "label",
      label: msg("File name"),
      type: "textarea",
      visibleWhen: (values) => values.kind === "message" && values.type === "file",
    },
    {
      name: "title",
      label: "Title",
      type: "input",
      description: msg("Rich titles can be 120 characters. Social titles stop at 80."),
      visibleWhen: (values) => values.kind === "message" && (values.type === "rich" || values.type === "social"),
    },
    {
      name: "description",
      label: msg("Description"),
      type: "textarea",
      required: true,
      visibleWhen: (values) => values.kind === "message" && (values.type === "link" || values.type === "rich" || values.type === "social"),
    },
    {
      name: "socialKind",
      label: msg("Platform"),
      type: "select",
      options: [
        { label: msg("LINE"), value: "line" },
        { label: msg("Facebook"), value: "facebook" },
        { label: msg("Instagram"), value: "instagram" },
        { label: msg("WebChat"), value: "webchat" },
        { label: msg("WhatsApp"), value: "whatsapp" },
      ],
      visibleWhen: (values) => values.kind === "message" && values.type === "social",
    },
    {
      name: "lineId",
      label: msg("LINE ID"),
      type: "input",
      visibleWhen: (values) => values.kind === "message" && values.type === "social" && values.socialKind === "line",
    },
    {
      name: "username",
      label: msg("Username"),
      type: "input",
      visibleWhen: (values) => values.kind === "message" && values.type === "social" && values.socialKind === "instagram",
    },
    {
      name: "phone",
      label: msg("Phone"),
      type: "input",
      description: msg("Country code and number, digits only."),
      visibleWhen: (values) => values.kind === "message" && values.type === "social" && values.socialKind === "whatsapp",
    },
    {
      name: "whatsappText",
      label: "Message",
      type: "textarea",
      description: msg("Text placed in the WhatsApp conversation."),
      visibleWhen: (values) => values.kind === "message" && values.type === "social" && values.socialKind === "whatsapp",
    },
    {
      name: "webchatText",
      label: msg("How to reach"),
      type: "textarea",
      visibleWhen: (values) => values.kind === "message" && values.type === "social" && values.socialKind === "webchat",
    },
    {
      name: "link",
      label: "Link",
      type: "cms-link",
      visibleWhen: (values) => values.kind === "message" && (values.type === "link"
        || values.type === "rich"
        || (values.type === "social" && (values.socialKind === "line" || values.socialKind === "facebook" || values.socialKind === "instagram"))),
    },
    {
      name: "selection",
      label: msg("Selection"),
      type: "select",
      required: true,
      props: { clearable: false },
      options: [
        { label: msg("Single"), value: "single" },
        { label: msg("Multiple"), value: "multiple" },
      ],
      visibleWhen: (values) => values.kind === "message" && values.type === "choice",
    },
    {
      name: "options",
      label: "Options",
      type: "array",
      visibleWhen: (values) => values.kind === "message" && values.type === "choice",
      props: {
        itemLabel: msg("Option"),
        defaultValue: { label: "" },
        emptyStateText: msg("No options yet."),
        summary: (value: Record<string, unknown>) => ({
          title: String(value.label || msg("Option")),
        }),
        fields: [
          { name: "label", label: "Label", type: "input", required: true },
        ],
      },
    },
    {
      name: "fields",
      label: "Fields",
      type: "array",
      visibleWhen: (values) => values.kind === "message" && values.type === "form",
      props: {
        itemLabel: "Field",
        defaultValue: { label: "", placeholder: "", type: "text", options: [] },
        emptyStateText: msg("No fields yet."),
        summary: (value: Record<string, unknown>) => ({
          title: String(value.label || "Field"),
          description: String(value.type ?? "text"),
        }),
        fields: [
          { name: "label", label: "Label", type: "input", required: true },
          { name: "placeholder", label: msg("Placeholder"), type: "input" },
          {
            name: "type",
            label: "Type",
            type: "select",
            options: chatFormFieldTypes.map((type) => ({ label: chatFormFieldTypeLabel(type), value: type })),
          },
          {
            name: "options",
            label: msg("Select options"),
            type: "array",
            visibleWhen: { field: "type", operator: "equals", value: "select" },
            props: {
              itemLabel: msg("Option"),
              defaultValue: { label: "" },
              summary: (value: Record<string, unknown>) => ({
                title: String(value.label || msg("Option")),
              }),
              fields: [
                { name: "label", label: "Label", type: "input", required: true },
              ],
            },
          },
        ],
      },
    },
    {
      name: "submit",
      label: msg("Submit button"),
      type: "input",
      description: msg("Leave empty to show Submit."),
      visibleWhen: (values) => values.kind === "message" && (values.type === "choice" || values.type === "form"),
    },
  ];
}

function messageDefaults(row: ChatLibraryRow | undefined, initialType?: ChatMessageType, initialKind?: ChatLibraryKind): Values {
  const markdown = typeof row?.content === "string" ? row.content : "";
  const content = row?.content && typeof row.content === "object" ? row.content as Record<string, unknown> : {};
  const kind: ChatLibraryKind = row?.kind === "knowledge" || row?.kind === "message"
    ? row.kind
    : initialKind === "knowledge" ? "knowledge" : "message";
  const storedType = chatMessageTypes.includes(row?.type as ChatMessageType) ? row!.type as ChatMessageType : undefined;
  const type = storedType ?? (initialType && chatMessageTypes.includes(initialType) ? initialType : "text");
  const knowledgeType: ChatKnowledgeType = chatKnowledgeTypes.includes(row?.type as ChatKnowledgeType) ? row!.type as ChatKnowledgeType : "corpus";
  const source = content.source && typeof content.source === "object" ? content.source as Record<string, unknown> : {};
  const reach = content.reach && typeof content.reach === "object" ? content.reach as Record<string, unknown> : {};
  const sourceAssetId = source.kind === "asset" && typeof source.assetId === "string" ? source.assetId : "";
  const coverId = (type === "file" || type === "image") && typeof content.image === "string"
    ? content.image
    : typeof content.assetId === "string"
      ? content.assetId
      : "";
  const options = Array.isArray(content.options) ? content.options as { value?: string; label?: string }[] : [];
  const fields = Array.isArray(content.fields)
    ? content.fields as { label?: string; placeholder?: string; type?: string; options?: { label?: string }[] }[]
    : [];
  return {
    remark: row?.remark ?? "",
    prompt: row?.prompt ?? "",
    keywords: row?.keywords ?? "",
    kind,
    type,
    knowledgeType,
    contentJson: markdown,
    text: typeof content.text === "string" ? content.text : "",
    answerPrompt: typeof content.prompt === "string" ? content.prompt : "",
    asset: sourceAssetId ? { reference: formatAssetReference("file"), id: sourceAssetId } : null,
    image: coverId ? { reference: formatAssetReference("image"), id: coverId } : null,
    label: typeof content.label === "string" ? content.label : "",
    title: typeof content.title === "string" ? content.title : "",
    description: typeof content.description === "string" ? content.description : "",
    link: type === "image" ? null : editorLink(content.link) ?? editorLink(reach.link),
    imageLink: type === "image" ? editorLink(content.link) : null,
    socialKind: chatSocialKinds.includes(content.kind as (typeof chatSocialKinds)[number])
      ? content.kind as (typeof chatSocialKinds)[number]
      : "line",
    lineId: typeof reach.lineId === "string" ? reach.lineId : "",
    username: typeof reach.username === "string" ? reach.username : "",
    phone: typeof reach.phone === "string" ? reach.phone : "",
    webchatText: reach.type === "webchat" && typeof reach.text === "string" ? reach.text : "",
    whatsappText: reach.type === "whatsapp" && typeof reach.text === "string" ? reach.text : "",
    selection: content.selection === "multiple" ? "multiple" : "single",
    options: options.map((option) => ({ label: option.label ?? "" })),
    fields: fields.map((field) => ({
      label: field.label ?? "",
      placeholder: field.placeholder ?? "",
      type: chatFormFieldTypes.includes(field.type as (typeof chatFormFieldTypes)[number])
        ? field.type as (typeof chatFormFieldTypes)[number]
        : "text",
      options: (field.options ?? []).map((option) => ({ label: option.label ?? "" })),
    })),
    submit: typeof content.submit === "string" ? content.submit : "",
  };
}

function corpusText(value: string) {
  const text = value.trim();
  return text || undefined;
}

function messageContent(values: Values) {
  const prompt = values.answerPrompt.trim();
  if (values.type === "text") return { text: values.text.trim() };
  if (values.type === "image") {
    return {
      image: values.image!.id,
      ...(isChatLink(values.imageLink) ? { link: storedLink(values.imageLink) } : {}),
    };
  }
  if (values.type === "file") {
    return {
      image: values.image!.id,
      source: { kind: "asset" as const, assetId: values.asset!.id },
      label: values.label.trim(),
    };
  }
  if (values.type === "link") {
    return { assetId: values.image!.id, description: values.description.trim(), link: storedLink(values.link!) };
  }
  if (values.type === "rich") {
    return {
      assetId: values.image!.id,
      title: values.title.trim(),
      description: values.description.trim(),
      link: storedLink(values.link!),
    };
  }
  if (values.type === "social") {
    const cover = values.image!.id;
    const title = values.title.trim();
    const description = values.description.trim();
    const kind = values.socialKind;
    const reach = kind === "line"
      ? { type: "line" as const, lineId: values.lineId.trim(), link: storedLink(values.link!) }
      : kind === "facebook"
        ? { type: "facebook" as const, link: storedLink(values.link!) }
        : kind === "instagram"
          ? { type: "instagram" as const, username: values.username.trim(), link: storedLink(values.link!) }
          : kind === "whatsapp"
            ? { type: "whatsapp" as const, phone: values.phone.trim(), text: values.whatsappText.trim() }
            : { type: "webchat" as const, text: values.webchatText.trim() };
    return { kind, assetId: cover, title, description, reach };
  }
  const submit = values.submit.trim();
  if (values.type === "choice") {
    return {
      text: values.text.trim(),
      ...(prompt ? { prompt } : {}),
      ...(values.selection === "multiple" ? { selection: "multiple" as const } : {}),
      ...(submit ? { submit } : {}),
      options: values.options.map((option) => ({ label: option.label.trim() })),
    };
  }
  return {
    text: values.text.trim(),
    ...(prompt ? { prompt } : {}),
    ...(submit ? { submit } : {}),
    fields: values.fields.map((field) => {
      const placeholder = field.placeholder.trim();
      return {
      label: field.label.trim(),
      ...(placeholder ? { placeholder } : {}),
      type: field.type,
      options: field.type === "select"
        ? field.options.map((option) => ({ label: option.label.trim() }))
        : [],
      };
    }),
  };
}

function storedLink(link: NonNullable<Values["link"]>) {
  return { reference: link.reference, id: link.id, target: link.target };
}

function editorLink(value: unknown): Values["link"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if ((row.target !== "_self" && row.target !== "_blank") || typeof row.id !== "string" || typeof row.reference !== "string") return null;
  if (row.reference !== "link" && !/^module\.[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(row.reference)) return null;
  return { reference: row.reference, id: row.id, target: row.target };
}

function isChatLink(value: Values["link"]): value is NonNullable<Values["link"]> {
  return editorLink(value) !== null && z.string().uuid().safeParse(value?.id).success;
}
