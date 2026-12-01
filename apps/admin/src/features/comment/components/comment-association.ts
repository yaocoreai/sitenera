import type { Path } from "react-hook-form";
import { z } from "zod";

import type { FormFieldSchema } from "@admin/common/form/types";
import { commentTargetFromAssociation } from "../lib/comment-admin";
import { msg } from "@admin/common/i18n";

const moduleEntrySchema = z.object({
  id: z.string(),
  reference: z.string(),
}).nullable();

function requireModuleEntry(
  values: { association: string; entry: { id: string; reference: string } | null },
  context: { addIssue: (issue: { code: "custom"; path: ["entry"]; message: string }) => void },
) {
  if (values.association !== "entry") return;
  if (commentTargetFromAssociation({ association: "entry", entry: values.entry })) return;
  context.addIssue({
    code: "custom",
    path: ["entry"],
    message: msg("Select a module entry."),
  });
}

export const commentFilterSchema = z.object({
  association: z.enum(["all", "site", "entry"]),
  entry: moduleEntrySchema,
  state: z.string(),
  mark: z.string(),
  authorKind: z.string(),
}).superRefine(requireModuleEntry);

export type CommentFilterValues = z.infer<typeof commentFilterSchema>;

export const commentFilterDefaults: CommentFilterValues = {
  association: "all",
  entry: null,
  state: "all",
  mark: "all",
  authorKind: "all",
};

export function commentAssociationFields<TValues extends { association: string; entry: { id: string; reference: string } | null }>(
  options?: { includeAll?: boolean },
): FormFieldSchema<TValues>[] {
  const includeAll = options?.includeAll !== false;
  return [
    {
      name: "association" as Path<TValues>,
      label: msg("Attach to"),
      type: "select",
      required: true,
      options: [
        ...(includeAll ? [{ label: msg("All"), value: "all" }] : []),
        { label: "Site", value: "site" },
        { label: "Module entry", value: "entry" },
      ],
    },
    {
      name: "entry" as Path<TValues>,
      label: "Module entry",
      type: "cms-module",
      required: true,
      placeholder: msg("Select a module entry"),
      description: msg("Choose a module, then one entry."),
      columnSpan: { base: 1, md: 2 },
      visibleWhen: { field: "association" as Path<TValues>, operator: "equals", value: "entry" },
      props: { multiple: false, crossModule: true },
    },
  ];
}
