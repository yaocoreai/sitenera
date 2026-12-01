import { AppForm } from "@admin/common/form/form";
import { t, msg } from "@admin/common/i18n";
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { commentApi, type CommentPolicy, type CommentSettingsView } from "@admin/api/modules/comment";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { commentEntryTargetType, commentSiteTargetType, toErrorMessage } from "../lib/comment-admin";
import { reportCommentError } from "./comment-feedback";
import {
  commentPolicyFields,
  commentPolicySchema,
  commentPolicyValues,
  commentQuotaSchema,
} from "./comment-policy-fields";

const schema = commentPolicySchema.extend(commentQuotaSchema.shape);
type Values = z.infer<typeof schema>;

const associations = {
  [commentSiteTargetType]: {
    label: "Site",
    description: msg("These rules apply to comments attached to the site. Rate limits apply to every comment."),
  },
  [commentEntryTargetType]: {
    label: "Module entry",
    description: msg("These rules apply to comments attached to module entries. Rate limits apply to every comment."),
  },
} as const;

export function CommentAssociationForm({ targetType }: { targetType: keyof typeof associations }) {
  const copy = associations[targetType];
  const settings = useQuery({
    queryKey: ["comment", "settings", targetType],
    queryFn: () => commentApi.settings.read({ scope: "type", targetType }),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (settings.isError && settings.data === undefined) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("{name} settings unavailable", { name: t(copy.label) })}</AlertTitle>
        <AlertDescription>{toErrorMessage(settings.error, "Refresh the page and try again.")}</AlertDescription>
      </Alert>
    );
  }
  if (!settings.data) {
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading {name} settings...", { name: t(copy.label) })}</p>;
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <p className="text-sm text-muted-foreground">{t(copy.description)}</p>
      {settings.isError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("{name} settings could not be refreshed", { name: t(copy.label) })}</AlertTitle>
          <AlertDescription>{toErrorMessage(settings.error, msg("The values on screen were kept."))}</AlertDescription>
        </Alert>
      ) : null}
      <AssociationFields targetType={targetType} label={copy.label} settings={settings.data} policy={settings.data.policy} />
    </div>
  );
}

function AssociationFields({
  targetType,
  label,
  settings,
  policy,
}: {
  targetType: string;
  label: string;
  settings: CommentSettingsView;
  policy: CommentPolicy;
}) {
  const client = useQueryClient();
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      ...commentPolicyFields<Values>(),
      {
        name: "windowSeconds",
        label: msg("Window seconds"),
        type: "number",
        required: true,
        props: { min: 1, max: 3600, step: 1 },
      },
      {
        name: "anonymousLimit",
        label: msg("Anonymous limit"),
        type: "number",
        required: true,
        props: { min: 1, max: 1000, step: 1 },
      },
      {
        name: "accountLimit",
        label: msg("Account limit"),
        type: "number",
        required: true,
        props: { min: 1, max: 1000, step: 1 },
      },
    ],
    [],
  );
  const refresh = () => client.invalidateQueries({ queryKey: ["comment", "settings"] });
  const typeVersion = settings.type?.version ?? undefined;
  const globalVersion = settings.global.version ?? undefined;
  const save = useMutation({
    mutationFn: async (values: Values) => {
      await commentApi.settings.update({
        scope: "type",
        targetType,
        policy: {
          enabled: values.enabled,
          allowedAuthors: values.allowedAuthors,
          allowReplies: values.allowReplies,
          allowAuthorEdit: values.allowAuthorEdit,
          allowAuthorDelete: values.allowAuthorDelete,
        },
        ...(typeVersion ? { expectedVersion: typeVersion } : {}),
      });
      await commentApi.settings.update({
        scope: "global",
        quota: {
          windowSeconds: values.windowSeconds,
          anonymousLimit: values.anonymousLimit,
          accountLimit: values.accountLimit,
        },
        ...(globalVersion ? { expectedVersion: globalVersion } : {}),
      });
    },
    onSuccess: async () => {
      toast.success(t("{label} settings saved", { label: t(label) }));
      await refresh();
    },
    onError: (error) => reportCommentError(error, t("Could not save {label} settings", { label: t(label) }), refresh, true),
  });
  const actions = useMemo<AppFormAction<Values>[]>(
    () => [
      { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
      { key: "submit", label: msg("Save settings"), type: "submit", loadingLabel: "Saving..." },
    ],
    [],
  );
  const values = commentPolicyValues(policy);
  return (
    <AppForm<Values>
      key={`${targetType}:${typeVersion ?? 0}:${globalVersion ?? 0}:${values.enabled}:${values.allowedAuthors.join(",")}:${values.allowReplies}:${values.allowAuthorEdit}:${values.allowAuthorDelete}:${settings.quota.windowSeconds}:${settings.quota.anonymousLimit}:${settings.quota.accountLimit}`}
      schema={schema}
      defaultValues={{
        ...values,
        windowSeconds: settings.quota.windowSeconds,
        anonymousLimit: settings.quota.anonymousLimit,
        accountLimit: settings.quota.accountLimit,
      }}
      fields={fields}
      actions={actions}
      layout={{ columns: 1, maxWidth: "full" }}
      disabled={save.isPending}
      onSubmit={async (next) => {
        await save.mutateAsync(next);
      }}
    />
  );
}
