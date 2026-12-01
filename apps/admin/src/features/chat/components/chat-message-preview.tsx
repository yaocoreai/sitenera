import { useQuery } from "@tanstack/react-query";

import { chatApi, type ChatLibraryRow } from "@admin/api/modules/chat";
import { cmsAssetBrowserUrl } from "@admin/features/cms/public";
import { ChatMessageCard, type ChatCardChrome } from "./message-card.tsx";
import { chatMessagePreviewQueryKey, toErrorMessage } from "../lib/chat";
import { t, msg } from "@admin/common/i18n";

type Props = {
  siteId: string;
  id: string;
  updatedAt: string;
};

export const adminChatCardChrome: ChatCardChrome = {
  bubble: "bg-muted",
  muted: "text-muted-foreground",
  well: "bg-background text-muted-foreground",
  choiceIdle: "bg-background hover:bg-muted",
  choiceOn: "border-primary bg-primary text-primary-foreground",
  control: "border bg-background",
  submit: "border-primary bg-primary text-primary-foreground",
  url: cmsAssetBrowserUrl,
};

export function ChatLibraryKnowledgePreview({ row }: { row: ChatLibraryRow }) {
  const content = typeof row.content === "string" ? row.content : "";
  return (
    <div className="grid w-full min-w-0 max-w-full gap-3 text-sm">
      <pre className="max-w-full overflow-auto whitespace-pre-wrap rounded-md border bg-background p-4 text-xs">{content}</pre>
    </div>
  );
}

export function ChatMessagePreview({ siteId, id, updatedAt }: Props) {
  const preview = useQuery({
    queryKey: chatMessagePreviewQueryKey(siteId, id, updatedAt),
    queryFn: () => chatApi.messagePreview(siteId, id),
  });
  return (
    <div className="grid w-full min-w-0 max-w-full grid-cols-1 gap-2">
      {preview.isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Loading preview...")}</p>
      ) : preview.isError ? (
        <p className="text-sm text-destructive">{toErrorMessage(preview.error, msg("Unable to preview this message."))}</p>
      ) : preview.data?.card ? (
        <div className="w-full min-w-0 max-w-full overflow-hidden rounded-md border bg-background p-4">
          <div className="w-full min-w-0 max-w-sm *:min-w-0 *:max-w-full">
            <ChatMessageCard card={preview.data.card} chrome={adminChatCardChrome} interactive />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("This message stays hidden in the window until its cover and link can be resolved.")}</p>
      )}
    </div>
  );
}
