import type { Path } from "react-hook-form";
import { z } from "zod";

import type { CommentPolicy } from "@admin/api/modules/comment";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import type { FormFieldSchema } from "@admin/common/form/types";
import { msg } from "@admin/common/i18n";

export const commentAuthors = ["anonymous", "guest", "member"] as const;

export function commentAuthorLabel(kind: (typeof commentAuthors)[number] | string) {
  if (kind === "anonymous") return "Anonymous";
  if (kind === "guest") return "Guest";
  if (kind === "member") return "Member";
  return kind;
}

export const commentPolicySchema = z.object({
  enabled: z.boolean(),
  allowedAuthors: z.array(z.enum(commentAuthors)),
  allowReplies: z.boolean(),
  allowAuthorEdit: z.boolean(),
  allowAuthorDelete: z.boolean(),
});

export type CommentPolicyValues = z.infer<typeof commentPolicySchema>;

const quotaWindowMessage = msg("Window is 1 to 3600.");
const quotaLimitMessage = msg("Limits are 1 to 1000.");

export const commentQuotaSchema = z.object({
  windowSeconds: z.number({ error: quotaWindowMessage }).int().min(1, quotaWindowMessage).max(3600, quotaWindowMessage),
  anonymousLimit: z.number({ error: quotaLimitMessage }).int().min(1, quotaLimitMessage).max(1000, quotaLimitMessage),
  accountLimit: z.number({ error: quotaLimitMessage }).int().min(1, quotaLimitMessage).max(1000, quotaLimitMessage),
});

export function commentPolicyValues(policy: CommentPolicy): CommentPolicyValues {
  return {
    enabled: policy.enabled,
    allowedAuthors: policy.allowedAuthors.filter((item): item is (typeof commentAuthors)[number] =>
      (commentAuthors as readonly string[]).includes(item),
    ),
    allowReplies: policy.allowReplies,
    allowAuthorEdit: policy.allowAuthorEdit,
    allowAuthorDelete: policy.allowAuthorDelete,
  };
}

function commentSwitchField<TValues extends CommentPolicyValues>(
  name: Path<TValues>,
  label: string,
): FormFieldSchema<TValues> {
  return {
    name,
    label,
    type: "select",
    options: [...booleanSelectOptions],
    props: { valueType: "boolean" },
  };
}

export function commentPolicyFields<TValues extends CommentPolicyValues>(): FormFieldSchema<TValues>[] {
  return [
    commentSwitchField<TValues>("enabled" as Path<TValues>, msg("Allow new comments")),
    {
      name: "allowedAuthors" as Path<TValues>,
      label: msg("Who can comment"),
      type: "select",
      description: msg("Leave this empty and nobody can post."),
      options: commentAuthors.map((kind) => ({ label: commentAuthorLabel(kind), value: kind })),
      props: { multiple: true },
    },
    commentSwitchField<TValues>("allowReplies" as Path<TValues>, msg("Allow replies")),
    commentSwitchField<TValues>("allowAuthorEdit" as Path<TValues>, msg("Allow authors to edit")),
    commentSwitchField<TValues>("allowAuthorDelete" as Path<TValues>, msg("Allow authors to delete")),
  ];
}
