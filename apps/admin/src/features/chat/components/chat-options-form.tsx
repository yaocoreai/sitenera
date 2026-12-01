import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { type ChatSettings } from "@admin/api/modules/chat";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { chatSettingsQueryKey, saveChatSettingsPatch, toErrorMessage } from "../lib/chat";
import { chatFormControls } from "../public";
import { t, msg } from "@admin/common/i18n";

const optionIdPattern = /^[A-Za-z0-9-]{1,36}$/;

const messageIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const schema = z.object({
  options: z.array(z.object({
    optionId: z.string().optional(),
    title: z.string(),
    messages: z.array(z.string()),
  })).max(12, msg("Use at most 12 window options")),
}).superRefine((values, ctx) => {
  for (const item of values.options) {
    const title = item.title.trim();
    if (!title) {
      ctx.addIssue({ code: "custom", path: ["options"], message: msg("Enter a label") });
      return;
    }
    if (title.length > 80) {
      ctx.addIssue({ code: "custom", path: ["options"], message: msg("Use at most 80 characters") });
      return;
    }
    if (item.messages.length < 1 || item.messages.length > 12 || item.messages.some((id) => !messageIdPattern.test(id))) {
      ctx.addIssue({ code: "custom", path: ["options"], message: item.messages.length > 12 ? msg("Use at most 12 messages") : msg("Select a message") });
      return;
    }
  }
});

type Values = z.infer<typeof schema>;

const actions: AppFormAction<Values>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
];

type Props = {
  siteId: string;
  settings: ChatSettings;
};

export function ChatOptionsForm({ siteId, settings }: Props) {
  const client = useQueryClient();
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      {
        name: "options",
        label: msg("Window options"),
        type: "array",
        description: msg("Quick replies above the chat input. Each option is a label and messages from the library."),
        props: {
          itemLabel: msg("Option"),
          defaultValue: { optionId: "", title: "", messages: [] },
          emptyStateText: msg("No window options yet."),
          summary: (value: Record<string, unknown>) => ({
            title: String(value.title || msg("Option")).split("\n")[0],
          }),
          fields: [
            {
              name: "title",
              label: "Label",
              type: "textarea",
              required: true,
              description: msg("Shown on the quick reply. Up to 80 characters."),
              props: { maxLength: 80 },
            },
            {
              name: "messages",
              label: "Messages",
              type: "cms-chat-messages",
              required: true,
              placeholder: "No messages yet.",
              props: { limit: 12, itemLabel: "Message" },
            },
          ],
        },
      },
    ],
    [],
  );
  const save = useMutation({
    mutationFn: (values: Values) => {
      const seen = new Set<string>();
      return saveChatSettingsPatch(siteId, {
        options: values.options.flatMap((item) => {
          const title = item.title.trim();
          const reply = item.messages.filter(Boolean).map((id) => ({ id }));
          if (!title || !reply.length) return [];
          const current = item.optionId?.trim() ?? "";
          const id = current && optionIdPattern.test(current) && !seen.has(current) ? current : crypto.randomUUID();
          seen.add(id);
          return [{ id, title, reply }];
        }),
      });
    },
    onSuccess: (saved) => {
      client.setQueryData(chatSettingsQueryKey(siteId), saved);
      toast.success(t("Window options saved"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save window options"))),
  });
  return (
    <AppForm<Values>
      key={`options:${settings.options.map((item) => `${item.id}:${item.reply.map((part) => part.id).join(",")}`).join("|")}`}
      schema={schema}
      defaultValues={{
        options: settings.options.map((item) => ({
          optionId: item.id,
          title: item.title,
          messages: item.reply.map((part) => part.id),
        })),
      }}
      fields={fields}
      controls={chatFormControls.controls}
      actions={actions}
      layout={{ columns: 1, maxWidth: "full" }}
      disabled={save.isPending}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
      }}
    />
  );
}
