import { t, msg } from "@admin/common/i18n";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { HttpError } from "@admin/api/http/error";
import { emailApi } from "@admin/api/modules/email";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormActionContext, FormFieldSchema } from "@admin/common/form/types";
import { emailAccountQueryKey, emailUsageQueryKey } from "../email-state";
import {
  buildEmailFormValues,
  createEmailTestFormValues,
  createEmptyEmailFormValues,
  emailFieldIssues,
  emailTestFieldIssues,
  hasEmailFormChanges,
  isEmailHost,
  isSmtpAddress,
  normalizeEmailFormValues,
  toErrorMessage,
  type EmailAccountRecord,
  type EmailFormValues,
  type EmailTestFormValues,
} from "../lib/email";

type EmailAccountFormValues = EmailFormValues & EmailTestFormValues;

const emailFormSchema = z.object({
  host: z.string().trim().min(1, msg("Enter an SMTP host")),
  port: z.number({ error: msg("Enter a port from 1 to 65535") }).int().min(1, msg("Enter a port from 1 to 65535")).max(65535, msg("Enter a port from 1 to 65535")),
  security: z.literal("tls"),
  username: z.string().trim().min(1, msg("Enter the SMTP username")),
  password: z.string().trim().min(1, msg("Enter the authorization code")).max(256, msg("Use at most 256 characters"))
    .refine((value) => !/[\r\n]/.test(value), msg("Authorization code cannot contain a line break")),
  fromEmail: z.string().trim().min(1, msg("Enter the from address")),
  fromName: z.string().trim().min(1, msg("Enter the from name")).max(128, msg("Use at most 128 characters"))
    .refine((value) => !/[\r\n]/.test(value), msg("From name cannot contain a line break")),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
}).superRefine((values, context) => {
  if (values.host.trim() && !isEmailHost(values.host)) {
    context.addIssue({ code: "custom", path: ["host"], message: msg("Enter a valid SMTP host") });
  }
  if (values.username.trim() && !isSmtpAddress(values.username)) {
    context.addIssue({ code: "custom", path: ["username"], message: msg("Enter a valid email address") });
  }
  if (values.fromEmail.trim() && !isSmtpAddress(values.fromEmail)) {
    context.addIssue({ code: "custom", path: ["fromEmail"], message: msg("Enter a valid email address") });
  }
});

type EmailAccountFormProps = {
  account?: EmailAccountRecord;
  testOnly?: boolean;
  defaults?: EmailFormValues;
  replacing?: boolean;
  canUpdate?: boolean;
  canTest?: boolean;
  testBlockedMessage?: string;
};

function testFieldIssues(values: EmailTestFormValues) {
  const issues: { path: keyof EmailTestFormValues; message: string }[] = [];
  const to = values.to.trim();
  const subject = values.subject.trim();
  const text = values.text.trim();
  if (!to) issues.push({ path: "to", message: msg("Enter a recipient") });
  else if (!isSmtpAddress(to)) issues.push({ path: "to", message: msg("Enter a valid email address") });
  if (!subject) issues.push({ path: "subject", message: msg("Enter a subject") });
  else if (/[\r\n]/.test(subject)) issues.push({ path: "subject", message: msg("Subject cannot contain a line break") });
  else if (subject.length > 998) issues.push({ path: "subject", message: msg("Use at most 998 characters") });
  if (!text) issues.push({ path: "text", message: msg("Enter a message") });
  else if (text.length > 10_000) issues.push({ path: "text", message: msg("Use at most 10000 characters") });
  return issues;
}

function createActions(
  mode: "create" | "edit" | "replace",
  canSubmit: boolean,
  canTest: boolean,
  sending: boolean,
  onTest: (context: FormActionContext<EmailAccountFormValues>) => Promise<void>,
): AppFormAction<EmailAccountFormValues>[] {
  const actions: AppFormAction<EmailAccountFormValues>[] = [];
  if (canTest) {
    actions.push({
      key: "test",
      label: sending ? "Sending..." : msg("Send test"),
      type: "button",
      variant: "outline",
      disabled: sending,
      onClick: onTest,
    });
  }
  if (!canSubmit) return actions;
  const label = mode === "edit" ? "Save changes" : mode === "replace" ? msg("Replace account") : msg("Create account");
  const loadingLabel = mode === "edit" ? "Saving..." : mode === "replace" ? msg("Replacing...") : msg("Creating...");
  actions.push(
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    {
      key: "submit",
      label,
      type: "submit",
      loadingLabel,
    },
  );
  return actions;
}

export function EmailAccountForm({
  account,
  testOnly = false,
  defaults,
  replacing = false,
  canUpdate = true,
  canTest = true,
  testBlockedMessage,
}: EmailAccountFormProps) {
  const queryClient = useQueryClient();
  const mode = account ? "edit" : replacing ? "replace" : "create";
  const canSubmit = !testOnly && (mode === "create" || canUpdate);
  const fieldsDisabled = mode !== "create" && !canUpdate;

  const saveMutation = useMutation({
    mutationFn: async (values: EmailAccountFormValues) => {
      const next = normalizeEmailFormValues(values);
      if (typeof next.port !== "number") {
        throw new Error(msg("Enter a port from 1 to 65535"));
      }
      if (account && !hasEmailFormChanges(account, next)) {
        return { changed: false as const, account };
      }
      return {
        changed: true as const,
        account: await emailApi.update({
          host: next.host,
          port: next.port,
          security: "tls",
          username: next.username,
          password: next.password,
          from: { email: next.fromEmail, name: next.fromName },
        }),
      };
    },
    onSuccess: async (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      queryClient.setQueryData(emailAccountQueryKey, result.account);
      await queryClient.invalidateQueries({ queryKey: emailAccountQueryKey });
      toast.success(mode === "edit" ? t("Email account updated") : mode === "replace" ? t("Email account replaced") : t("Email account created"));
    },
    onError: async (error) => {
      if (emailFieldIssues(error).length) return;
      await queryClient.invalidateQueries({ queryKey: emailAccountQueryKey });
      toast.error(toErrorMessage(error, mode === "edit" ? msg("Failed to update email account") : msg("Failed to save email account")));
    },
  });

  const sendMutation = useMutation({
    mutationFn: (values: EmailTestFormValues) => emailApi.test({
      to: values.to.trim(),
      subject: values.subject.trim(),
      text: values.text.trim(),
    }),
    onSuccess: async (result) => {
      toast.success(t("Test message sent"), { description: result.id });
      await queryClient.invalidateQueries({ queryKey: emailUsageQueryKey });
    },
    onError: async (error) => {
      if (emailTestFieldIssues(error).length) return;
      if (error instanceof HttpError && (error.status === 404 || error.code === "email_account_invalid")) {
        await queryClient.invalidateQueries({ queryKey: emailAccountQueryKey });
      }
      toast.error(toErrorMessage(error, msg("Failed to send the test message")));
    },
  });

  const initialValues = useMemo<EmailAccountFormValues>(
    () => ({
      ...(account ? buildEmailFormValues(account) : defaults ?? createEmptyEmailFormValues()),
      ...createEmailTestFormValues(),
    }),
    [account, defaults],
  );
  const fields = useMemo<FormFieldSchema<EmailAccountFormValues>[]>(
    () => ([
      {
        name: "host",
        label: msg("SMTP host"),
        type: "input",
        required: true,
        disabled: fieldsDisabled,
        placeholder: "smtp.exmail.qq.com",
      },
      {
        name: "port",
        label: msg("Port"),
        type: "number",
        required: true,
        disabled: fieldsDisabled,
        placeholder: "465",
        props: { min: 1, max: 65535, step: 1 },
      },
      {
        name: "security",
        label: "Security",
        type: "select",
        required: true,
        disabled: true,
        description: msg("The connection is encrypted from the start."),
        options: [{ label: msg("TLS"), value: "tls" }],
      },
      {
        name: "username",
        label: msg("Username"),
        type: "input",
        required: true,
        disabled: fieldsDisabled,
        placeholder: "mail@example.com",
      },
      {
        name: "password",
        label: msg("Authorization code"),
        type: "password",
        required: true,
        disabled: fieldsDisabled,
        props: { autoComplete: "off" },
      },
      {
        name: "fromEmail",
        label: msg("From address"),
        type: "input",
        required: true,
        disabled: fieldsDisabled,
        placeholder: "mail@example.com",
      },
      {
        name: "fromName",
        label: msg("From name"),
        type: "input",
        required: true,
        disabled: fieldsDisabled,
        placeholder: msg("Example"),
      },
      {
        name: "to",
        label: msg("Recipient"),
        type: "input",
        disabled: !canTest,
        placeholder: "person@example.com",
      },
      {
        name: "subject",
        label: msg("Subject"),
        type: "input",
        disabled: !canTest,
      },
      {
        name: "text",
        label: "Message",
        type: "textarea",
        disabled: !canTest,
        props: { rows: 5 },
      },
    ] satisfies FormFieldSchema<EmailAccountFormValues>[]).filter((field) => !testOnly || ["to", "subject", "text"].includes(field.name)),
    [canTest, fieldsDisabled, testOnly],
  );

  async function sendTest(context: FormActionContext<EmailAccountFormValues>) {
    context.form.clearErrors(["to", "subject", "text"]);
    const issues = testFieldIssues(context.values);
    if (issues.length) {
      for (const issue of issues) {
        context.form.setError(issue.path, { message: issue.message });
      }
      return;
    }
    if (testBlockedMessage) {
      toast.error(t(testBlockedMessage));
      return;
    }
    try {
      await sendMutation.mutateAsync(context.values);
    } catch (error) {
      for (const issue of emailTestFieldIssues(error)) {
        context.form.setError(issue.path, { message: issue.message, type: issue.type });
      }
    }
  }

  return (
    <AppForm<EmailAccountFormValues>
      key={account ? `email-${account.version}` : replacing ? "email-replace" : "email-create"}
      schema={testOnly ? undefined : emailFormSchema}
      defaultValues={initialValues}
      fields={fields}
      layout={{ columns: 1, maxWidth: "full" }}
      actions={createActions(mode, canSubmit, canTest, sendMutation.isPending, sendTest)}
      disabled={saveMutation.isPending || sendMutation.isPending}
      onSubmit={async (values) => {
        if (canSubmit) await saveMutation.mutateAsync(values);
      }}
      onSubmitError={(error) => emailFieldIssues(error)}
    />
  );
}
