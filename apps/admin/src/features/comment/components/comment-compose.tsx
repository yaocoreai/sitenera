import { AppForm } from "@admin/common/form/form";
import { useMemo, useState } from "react";
import type { Path } from "react-hook-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { commentApi, type CommentItem } from "@admin/api/modules/comment";
import { richTextToHtml, type RichTextNode } from "@admin/common/editor/rich-text";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { commentReplyLabel, commentTargetFromAssociation } from "../lib/comment-admin";
import { commentAssociationFields } from "./comment-association";
import { reportCommentError } from "./comment-feedback";
import { t, msg } from "@admin/common/i18n";
import { guestFormControls } from "@admin/features/guest/public";
import { memberFormControls } from "@admin/features/member/public";

const entrySchema = z.object({
  id: z.string(),
  reference: z.string(),
}).nullable();

const memberSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(128),
  account: z.string(),
  email: z.string().nullable(),
}).nullable();

const guestSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(128),
  email: z.string().nullable(),
}).nullable();

const richTextSchema = z.array(z.object({ type: z.string() }).passthrough());

const authorSchema = z.object({
  authorKind: z.enum(["anonymous", "guest", "member"]),
  member: memberSchema,
  guest: guestSchema,
  body: richTextSchema,
});

const commentComposeSchema = authorSchema.extend({
  association: z.enum(["site", "entry"]),
  entry: entrySchema,
}).superRefine((values, context) => {
  requireAuthor(values, context);
  if (values.association !== "entry") return;
  if (commentTargetFromAssociation(values)) return;
  context.addIssue({ code: "custom", path: ["entry"], message: msg("Select a module entry.") });
});

const replyComposeSchema = authorSchema.extend({
  parentId: z.string().min(1, msg("Select who to reply to.")),
}).superRefine(requireAuthor);

type CommentComposeValues = z.infer<typeof commentComposeSchema>;
type ReplyComposeValues = z.infer<typeof replyComposeSchema>;
type AuthorDraft = z.infer<typeof authorSchema>;

const emptyAuthor = {
  authorKind: "anonymous" as const,
  member: null,
  guest: null,
  body: [] as AuthorDraft["body"],
};

const commentDefaults: CommentComposeValues = {
  association: "site",
  entry: null,
  ...emptyAuthor,
};

const replyPageSize = 100;

const formLayout = { columns: 1, maxWidth: "sm", align: "center" } as const;

export type CommentComposeParent = {
  id: string;
  authorName: string;
  rootId: string;
  rootAuthorName: string;
};

export function CommentComposer({
  open,
  onOpenChange,
  parent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parent: CommentComposeParent | null;
}) {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const replying = parent !== null;
  const rootId = parent?.rootId ?? "";
  const targets = useQuery({
    queryKey: ["comment", "items", "reply-targets", rootId],
    enabled: open && replying && rootId.length > 0,
    queryFn: () => listReplyTargets(rootId),
  });
  const replyToOptions = useMemo(
    () => parent ? replyTargetOptions(parent, targets.data ?? []) : [],
    [parent, targets.data],
  );
  const commentFields = useMemo<FormFieldSchema<CommentComposeValues>[]>(
    () => [
      ...commentAssociationFields<CommentComposeValues>({ includeAll: false }).map((field) => ({
        ...field,
        description: undefined,
        columnSpan: undefined,
      })),
      ...contentFields<CommentComposeValues>(),
    ],
    [],
  );
  const replyFields = useMemo<FormFieldSchema<ReplyComposeValues>[]>(
    () => [
      {
        name: "parentId",
        label: msg("Reply to"),
        type: "select",
        required: true,
        options: replyToOptions,
        props: { clearable: false },
      },
      ...contentFields<ReplyComposeValues>(),
    ],
    [replyToOptions],
  );

  async function createComment(values: AuthorDraft & Partial<CommentComposeValues>) {
    const author = authorPayload(values);
    const body = richTextToHtml(values.body as RichTextNode[]);
    if (parent) {
      const reply = values as ReplyComposeValues;
      return commentApi.comments.create({ parentId: reply.parentId, ...author, body });
    }
    const target = commentTargetFromAssociation({
      association: values.association ?? "site",
      entry: values.entry ?? null,
    });
    if (!target?.targetType || !target.targetId) throw new Error(msg("Select a site or module entry."));
    return commentApi.comments.create({
      targetType: target.targetType,
      targetId: target.targetId,
      ...author,
      body,
    });
  }

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={replying ? t("Reply") : t("Add comment")}
      description={replying
        ? t("Choose who this reply answers under the current comment. It stays on the same site or module entry.")
        : t("Attach the comment to the site or one module entry, then write it.")}
    >
      {replying ? (
        <AppForm<ReplyComposeValues>
          key={parent.id}
          schema={replyComposeSchema}
          defaultValues={{ ...emptyAuthor, parentId: parent.id }}
          fields={replyFields}
          controls={{ ...guestFormControls.controls, ...memberFormControls.controls }}
          actions={replyActions}
          layout={formLayout}
          disabled={saving}
          onSubmit={async (values) => {
            setSaving(true);
            try {
              await createComment(values);
              toast.success(t("Reply added"));
              onOpenChange(false);
              await client.invalidateQueries({ queryKey: ["comment", "items"] });
            } catch (error) {
              reportCommentError(error, msg("Could not add the reply."));
            } finally {
              setSaving(false);
            }
          }}
        />
      ) : (
        <AppForm<CommentComposeValues>
          schema={commentComposeSchema}
          defaultValues={commentDefaults}
          fields={commentFields}
          controls={{ ...guestFormControls.controls, ...memberFormControls.controls }}
          actions={commentActions}
          layout={formLayout}
          disabled={saving}
          onSubmit={async (values) => {
            setSaving(true);
            try {
              await createComment(values);
              toast.success(t("Comment added"));
              onOpenChange(false);
              await client.invalidateQueries({ queryKey: ["comment", "items"] });
            } catch (error) {
              reportCommentError(error, msg("Could not add the comment."));
            } finally {
              setSaving(false);
            }
          }}
        />
      )}
    </SheetView>
  );
}

const commentActions: AppFormAction<CommentComposeValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: msg("Save comment"), type: "submit", loadingLabel: "Saving..." },
];

const replyActions: AppFormAction<ReplyComposeValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: msg("Save reply"), type: "submit", loadingLabel: "Saving..." },
];

function contentFields<TValues extends AuthorDraft>(): FormFieldSchema<TValues>[] {
  return [
    {
      name: "authorKind" as Path<TValues>,
      label: msg("Posted as"),
      type: "select",
      required: true,
      options: [
        { label: "Anonymous", value: "anonymous" },
        { label: "Guest", value: "guest" },
        { label: "Member", value: "member" },
      ],
    },
    {
      name: "guest" as Path<TValues>,
      label: "Guest",
      type: "guest-account",
      required: true,
      placeholder: "Select a guest",
      visibleWhen: { field: "authorKind" as Path<TValues>, operator: "equals", value: "guest" },
    },
    {
      name: "member" as Path<TValues>,
      label: "Member",
      type: "member-account",
      required: true,
      placeholder: "Select a member",
      visibleWhen: { field: "authorKind" as Path<TValues>, operator: "equals", value: "member" },
    },
    {
      name: "body" as Path<TValues>,
      label: "Comment",
      type: "richtext",
      required: true,
      props: { height: 220 },
    },
  ];
}

function requireAuthor(
  values: AuthorDraft,
  context: { addIssue: (issue: { code: "custom"; path: ["member" | "guest" | "body"]; message: string }) => void },
) {
  if (values.authorKind === "member" && !values.member?.id) {
    context.addIssue({ code: "custom", path: ["member"], message: msg("Select a member.") });
  }
  if (values.authorKind === "guest" && !values.guest?.id) {
    context.addIssue({ code: "custom", path: ["guest"], message: msg("Select a guest.") });
  }
  if (!richTextPlain(values.body).trim()) {
    context.addIssue({ code: "custom", path: ["body"], message: msg("Enter a comment.") });
  }
}

function authorPayload(values: AuthorDraft) {
  if (values.authorKind === "member") {
    return { authorKind: "member" as const, authorId: values.member?.id ?? null, authorName: values.member?.name ?? null };
  }
  if (values.authorKind === "guest") {
    return { authorKind: "guest" as const, authorId: values.guest?.id ?? null, authorName: values.guest?.name ?? null };
  }
  return { authorKind: "anonymous" as const };
}

async function listReplyTargets(rootId: string) {
  const first = await commentApi.comments.list({ rootId, page: 1, pageSize: replyPageSize });
  const items = [...first.items];
  const pages = Math.ceil(first.total / replyPageSize);
  for (let page = 2; page <= pages; page += 1) {
    const next = await commentApi.comments.list({ rootId, page, pageSize: replyPageSize });
    items.push(...next.items);
  }
  return items;
}

function replyTargetOptions(parent: CommentComposeParent, replies: CommentItem[]) {
  const options = [{
    value: parent.rootId,
    label: commentReplyLabel(parent.rootAuthorName, null),
  }];
  for (const reply of replies) {
    if (reply.id === parent.rootId || reply.state === "deleted") continue;
    options.push({
      value: reply.id,
      label: commentReplyLabel(reply.authorName, reply.replyToName),
    });
  }
  if (!options.some((option) => option.value === parent.id)) {
    options.push({
      value: parent.id,
      label: commentReplyLabel(parent.authorName, null),
    });
  }
  return options;
}

function richTextPlain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(richTextPlain).join("");
  const node = value as { text?: unknown; content?: unknown; children?: unknown };
  return `${typeof node.text === "string" ? node.text : ""}${richTextPlain(node.content)}${richTextPlain(node.children)}`;
}
