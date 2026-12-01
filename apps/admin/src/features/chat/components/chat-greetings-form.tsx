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
  greetings: z.array(z.string().uuid(msg("Select a message"))).max(20, msg("Use at most 20 greetings")),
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

export function ChatGreetingsForm({ siteId, settings }: Props) {
  const client = useQueryClient();
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      {
        name: "greetings",
        label: "Greetings",
        type: "cms-chat-messages",
        description: msg("Shown when a visitor opens the chat window. A conversation is saved after they send a message or choose an option."),
        placeholder: msg("No greeting yet."),
        props: { limit: 20 },
      },
    ],
    [],
  );
  const save = useMutation({
    mutationFn: (values: Values) =>
      saveChatSettingsPatch(siteId, {
        greetings: values.greetings.map((id) => ({ id })),
      }),
    onSuccess: (saved) => {
      client.setQueryData(chatSettingsQueryKey(siteId), saved);
      toast.success(t("Greetings saved"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save greetings"))),
  });
  return (
    <AppForm<Values>
      key={`greetings:${settings.greetings.map((item) => item.id).join(",")}`}
      schema={schema}
      defaultValues={{
        greetings: settings.greetings.map((item) => item.id),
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
