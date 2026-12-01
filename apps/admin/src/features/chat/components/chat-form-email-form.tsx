import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { useFormContext } from "react-hook-form";

import type { ChatSettings } from "@admin/api/modules/chat";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { msg, t } from "@admin/common/i18n";
import { ChatEmailTemplateActions, chatEmailTemplateExamples } from "./chat-email-template-actions";
import { chatSettingsQueryKey, saveChatSettingsPatch, toErrorMessage } from "../lib/chat";

const recipientEmail = z.email().max(254);
const schema = z.object({
  enabled: z.boolean(),
  recipient: z.string().trim(),
  customTemplate: z.boolean(),
  subject: z.string().trim(),
  text: z.string().trim(),
  html: z.string().trim(),
}).superRefine((values, context) => {
  if (values.enabled && !recipientEmail.safeParse(values.recipient).success) {
    context.addIssue({ code: "custom", path: ["recipient"], message: msg("Enter an email address.") });
  }
  if (values.customTemplate) {
    if (!values.subject || values.subject.length > 200 || /[\r\n]/.test(values.subject) || values.subject.includes("{{fields}}")) {
      context.addIssue({ code: "custom", path: ["subject"], message: msg("Enter a single-line subject without the form fields placeholder.") });
    }
    if (values.text.length > 8_000 || !values.text.includes("{{fields}}")) {
      context.addIssue({ code: "custom", path: ["text"], message: msg("Include the form fields placeholder in the email body.") });
    }
    if (values.html && (values.html.length > 8_000 || !values.html.includes("{{fields}}"))) {
      context.addIssue({ code: "custom", path: ["html"], message: msg("Include the form fields placeholder in the email body.") });
    }
  }
});

type Values = z.infer<typeof schema>;

const fields: FormFieldSchema<Values>[] = [
  {
    name: "enabled",
    label: msg("Email chat form submissions"),
    description: msg("Send a copy of every submitted chat form to one email address."),
    type: "switch",
  },
  {
    name: "recipient",
    label: msg("Recipient email"),
    type: "input",
    required: true,
    props: { inputType: "email", maxLength: 254 },
    visibleWhen: (values) => values.enabled,
  },
  {
    name: "customTemplate",
    label: msg("Use a custom template"),
    description: msg("The default email includes the submission reference and all form answers."),
    type: "switch",
  },
  {
    name: "subject",
    label: msg("Email subject"),
    type: "input",
    required: true,
    props: { maxLength: 200 },
    description: msg("Use {{reference}} to insert the submission reference."),
    visibleWhen: (values) => values.customTemplate,
  },
  {
    name: "text",
    label: msg("Email text"),
    type: "code",
    required: true,
    props: { language: "plaintext", minHeight: 240, wordWrap: true, expandable: false },
    description: msg("Include {{fields}} for the form answers. Use {{reference}} for the submission reference."),
    visibleWhen: (values) => values.customTemplate,
  },
  {
    name: "html",
    label: msg("Email HTML"),
    type: "code",
    props: { language: "html", minHeight: 240, wordWrap: true, expandable: false },
    description: msg("Leave empty to generate HTML from the plain-text body."),
    visibleWhen: (values) => values.customTemplate,
  },
];

const actions: AppFormAction<Values>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
];

export function ChatFormEmailForm({ siteId, settings }: { siteId: string; settings: ChatSettings }) {
  const client = useQueryClient();
  const enabled = settings.formEmail?.enabled ?? false;
  const recipient = settings.formEmail?.recipient ?? "";
  const template = settings.formEmail?.template;
  const save = useMutation({
    mutationFn: async (values: Values) => {
      const formEmail = {
        enabled: values.enabled,
        recipient: values.enabled || !values.recipient ? values.recipient : recipient,
        ...(values.customTemplate ? {
          template: { subject: values.subject, text: values.text, ...(values.html ? { html: values.html } : {}) },
        } : {}),
      };
      const saved = await saveChatSettingsPatch(siteId, { formEmail });
      if (saved.formEmail?.enabled !== formEmail.enabled || saved.formEmail.recipient !== formEmail.recipient
        || saved.formEmail.template?.subject !== formEmail.template?.subject || saved.formEmail.template?.text !== formEmail.template?.text
        || saved.formEmail.template?.html !== formEmail.template?.html) {
        throw new Error(msg("The service did not save the email notification settings."));
      }
      return saved;
    },
    onSuccess: (saved) => {
      client.setQueryData(chatSettingsQueryKey(siteId), saved);
      toast.success(t("Email notification settings saved"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save email notification settings"))),
  });

  return (
    <AppForm<Values>
      key={JSON.stringify([enabled, recipient, template])}
      schema={schema}
      defaultValues={{
        enabled,
        recipient,
        customTemplate: Boolean(template),
        subject: template?.subject ?? chatEmailTemplateExamples.subject,
        text: template?.text ?? chatEmailTemplateExamples.text,
        html: template ? template.html ?? "" : chatEmailTemplateExamples.html,
      }}
      fields={fields}
      renderFieldActionBefore={(field) => "name" in field && (field.name === "subject" || field.name === "text" || field.name === "html")
        ? <TemplateFieldActions field={field.name} disabled={save.isPending} />
        : null}
      actions={actions}
      layout={{ columns: 1, maxWidth: "full" }}
      disabled={save.isPending}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
      }}
    />
  );
}

function TemplateFieldActions({ field, disabled }: { field: keyof typeof chatEmailTemplateExamples; disabled: boolean }) {
  const { setValue } = useFormContext<Values>();
  return (
    <ChatEmailTemplateActions field={field} disabled={disabled}
      onExample={(value) => setValue(field, value, { shouldDirty: true, shouldValidate: true })}
    />
  );
}
