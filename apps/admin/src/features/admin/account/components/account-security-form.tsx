import { useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { useAuth } from "@admin/features/admin/login";
import { profileApi } from "@admin/api/modules/profile";
import { t, msg } from "@admin/common/i18n";

const securityFormSchema = z
  .object({
    currentPassword: z.string().min(1, msg("Enter your current password.")).max(256, msg("Use at most 256 characters")),
    password: z.string().trim().min(8, msg("The new password must contain at least 8 characters")).max(256, msg("Use at most 256 characters")),
    confirmPassword: z.string().trim().min(1, msg("Enter the new password again")),
  })
  .superRefine((values, context) => {
    if (values.password !== values.confirmPassword) {
      context.addIssue({
        code: "custom",
        path: ["confirmPassword"],
        message: msg("The new passwords do not match"),
      });
    }
  });

type SecurityFormValues = z.infer<typeof securityFormSchema>;

const actions: AppFormAction<SecurityFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  {
    key: "submit",
    label: msg("Save password"),
    type: "submit",
    loadingLabel: "Saving...",
  },
];

const fields: FormFieldSchema<SecurityFormValues>[] = [
  {
    name: "currentPassword",
    label: "Current password",
    type: "password",
    props: { autoComplete: "current-password" },
    required: true,
  },
  {
    name: "password",
    label: "New password",
    type: "password",
    required: true,
    placeholder: msg("At least 8 characters"),
    description: msg("Saving a new password signs you out of this session."),
  },
  {
    name: "confirmPassword",
    label: msg("Confirm new password"),
    type: "password",
    required: true,
    placeholder: msg("Enter the new password again"),
  },
];

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

export function AccountSecurityForm() {
  const { signOut } = useAuth();
  const [saving, setSaving] = useState(false);
  async function savePassword({ currentPassword, password }: SecurityFormValues) {
    setSaving(true);
    try {
      await profileApi.password({ currentPassword, password });
      toast.success(t("Password updated"));
      await signOut();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to update password")));
      throw error;
    } finally {
      setSaving(false);
    }
  }
  const initialValues = useMemo<SecurityFormValues>(
    () => ({ currentPassword: "", password: "", confirmPassword: "" }),
    [],
  );

  return (
    <AppForm<SecurityFormValues>
      schema={securityFormSchema}
      defaultValues={initialValues}
      fields={fields}
      layout={{ columns: 1, maxWidth: "full" }}
      actions={actions}
      disabled={saving}
      onSubmit={savePassword}
    />
  );
}
