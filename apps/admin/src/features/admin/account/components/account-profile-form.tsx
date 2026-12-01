import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { profileApi, type AdminProfile } from "@admin/api/modules/profile";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { applyAdminSession, getSession } from "@admin/features/admin/login";
import { intlLocale, t, useLocale, msg } from "@admin/common/i18n";

const profileFormSchema = z.object({
  account: z.string().trim().min(1, msg("Enter the login account")).max(64, msg("Use at most 64 characters")),
  name: z.string().trim().min(1, msg("Enter the administrator name")).max(128, msg("Use at most 128 characters")),
  email: z.string(),
  lastLoginAt: z.string(),
});

type ProfileFormValues = z.infer<typeof profileFormSchema>;

const actions: AppFormAction<ProfileFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  {
    key: "submit",
    label: msg("Save profile"),
    type: "submit",
    loadingLabel: "Saving...",
  },
];

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return t("Not recorded");
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

type AccountProfileFormProps = {
  admin: AdminProfile;
  onChangeEmail(): void;
};

export function AccountProfileForm({ admin, onChangeEmail }: AccountProfileFormProps) {
  const queryClient = useQueryClient();
  const saveMutation = useMutation({
    mutationFn: async (values: ProfileFormValues) => {
      const name = values.name.trim();
      const account = values.account.trim();
      const nameChanged = name !== admin.name.trim();
      const accountChanged = account !== admin.account.trim();
      if (!nameChanged && !accountChanged) return { changed: false as const };
      await profileApi.update({
        ...(nameChanged ? { name } : {}),
        ...(accountChanged ? { account } : {}),
      });
      return { changed: true as const };
    },
    onSuccess: async (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      toast.success(t("Account profile updated"));
      await queryClient.invalidateQueries({ queryKey: ["access", "current-admin-profile"] });
      applyAdminSession(await getSession());
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to update account profile")));
    },
  });
  const locale = useLocale();
  const initialValues = useMemo<ProfileFormValues>(
    () => ({
      account: admin.account,
      name: admin.name,
      email: admin.email?.trim() || msg("Not set"),
      lastLoginAt: admin.lastLoginAt ?? "",
    }),
    [admin.account, admin.email, admin.lastLoginAt, admin.name, locale],
  );
  const fields = useMemo<FormFieldSchema<ProfileFormValues>[]>(
    () => [
      {
        name: "account",
        label: msg("Login account"),
        type: "input",
        required: true,
        placeholder: msg("Enter the login account"),
      },
      {
        name: "name",
        label: msg("Display name"),
        type: "input",
        required: true,
        placeholder: msg("Enter the administrator name"),
      },
      {
        name: "email",
        label: "Email",
        type: "display",
        props: {
          render: (value: unknown) => (
            <span className="flex w-full items-center justify-between gap-3">
              <span className="min-w-0 truncate">{typeof value === "string" ? t(value) : ""}</span>
              <button
                type="button"
                className="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
                onClick={onChangeEmail}
              >
                {t("Change")}</button>
            </span>
          ),
        },
      },
      {
        name: "lastLoginAt",
        label: "Last sign-in",
        type: "display",
        props: {
          render: (value: unknown) => formatDateTime(typeof value === "string" ? value : undefined),
        },
      },
    ],
    [locale, onChangeEmail],
  );

  return (
    <AppForm<ProfileFormValues>
      key={`profile-${admin.updatedAt}`}
      schema={profileFormSchema}
      defaultValues={initialValues}
      fields={fields}
      layout={{ columns: 1, maxWidth: "full" }}
      actions={actions}
      disabled={saveMutation.isPending}
      onSubmit={async (values) => {
        await saveMutation.mutateAsync(values);
      }}
    />
  );
}
