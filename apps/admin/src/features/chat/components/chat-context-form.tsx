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

const schema = z.object({
  context: z.array(z.string().uuid(msg("Select an entry"))).max(20, msg("Use at most 20 entries")),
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

export function ChatContextForm({ siteId, settings }: Props) {
  const client = useQueryClient();
  const context = settings.context ?? [];
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      {
        name: "context",
        label: msg("Initial context"),
        type: "cms-chat-messages",
        description: msg("The prompt on each selected corpus entry or message is added to the agent instructions when a reply starts. Keywords are not added. An entry with an empty prompt adds nothing. The model searches the corpus and messages by keywords through the chat tool."),
        placeholder: msg("No corpus or message prompt yet."),
        props: { limit: 20, itemLabel: "Entry", library: true },
      },
    ],
    [],
  );
  const save = useMutation({
    mutationFn: (values: Values) =>
      saveChatSettingsPatch(siteId, {
        context: values.context.map((id) => ({ id })),
      }),
    onSuccess: (saved) => {
      client.setQueryData(chatSettingsQueryKey(siteId), saved);
      toast.success(t("Corpus settings saved"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save corpus prompts"))),
  });
  return (
    <AppForm<Values>
      key={`context:${context.map((item) => item.id).join(",")}`}
      schema={schema}
      defaultValues={{
        context: context.map((item) => item.id),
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
