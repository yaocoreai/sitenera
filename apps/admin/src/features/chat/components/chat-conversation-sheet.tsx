import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";

import { chatApi, type ChatMessage } from "@admin/api/modules/chat";
import { cmsEntryApi } from "@admin/api/modules/cms-entry";
import { useResolvedIds } from "@admin/common/query/resolve-cached";
import { Card, CardContent } from "@admin/common/ui/card";
import { cmsEntryResolveScope, siteModulesQueryOptions } from "@admin/features/cms/public";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { ChatMessageCard, type ChatShownCard } from "./message-card.tsx";
import { chatConversationQueryKey, toErrorMessage } from "../lib/chat";
import { adminChatCardChrome } from "./chat-message-preview";
import { ChatMarkBadge } from "./chat-mark";
import { t, msg } from "@admin/common/i18n";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  conversationId?: string;
};

type FormField = Extract<ChatShownCard, { type: "form" }>["fields"][number];

export function ChatConversationSheet({ open, onOpenChange, siteId, conversationId }: Props) {
  const shownId = useRef(conversationId);
  if (conversationId) shownId.current = conversationId;
  const conversationKey = conversationId ?? shownId.current;
  const detail = useQuery({
    queryKey: chatConversationQueryKey(siteId, conversationKey),
    queryFn: () => chatApi.conversation(siteId, conversationKey!),
    enabled: open && Boolean(conversationKey),
  });
  const { moduleId, entryId, pageId } = detail.data ?? {};
  const modules = useQuery({
    ...siteModulesQueryOptions(siteId),
    enabled: open && Boolean(moduleId),
  });
  const entries = useResolvedIds({
    scope: cmsEntryResolveScope(siteId),
    ids: entryId ? [entryId] : [],
    enabled: open && Boolean(entryId),
    load: (ids) => cmsEntryApi.resolve({ siteId, entries: ids.map((id) => ({ id })) }),
    idOf: (entry) => entry.id,
  });
  const entryPage = useQuery({
    queryKey: ["chat", "conversation-entry-page", siteId, entryId],
    queryFn: ({ signal }) => cmsEntryApi.read({ entryId: entryId! }, signal),
    enabled: open && Boolean(entryId && pageId),
  });
  const module = modules.data?.find((item) => item.id === moduleId);
  const entry = entries.data?.find((item) => item.id === entryId);
  const page = entryPage.data?.page?.id === pageId ? entryPage.data?.page : undefined;
  const messages = detail.data?.messages ?? [];
  return (
    <PageSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("Conversation")}
      description={detail.data ? (
        <span className="flex w-full min-w-0 flex-wrap items-center gap-2">
          <ChatMarkBadge mark={detail.data.mark} />
          <span className="min-w-0 break-all">{detail.data.path} · {detail.data.locale}</span>
        </span>
      ) : t("Text and card messages for this visitor ticket.")}
      size="form"
      bodyClassName="px-4 pb-6"
    >
      {moduleId || entryId || pageId ? (
        <div className="mb-4 grid gap-2">
          {moduleId && <ContextCard label={t("Module")} title={module?.name} description={module?.key} id={moduleId} loading={modules.isLoading} />}
          {entryId && <ContextCard label={t("Entry")} title={entry?.title} description={entry?.remark || entry?.href} image={entry?.image?.url} id={entryId} loading={entries.isLoading} />}
          {pageId && <ContextCard label={t("Page")} title={page?.fullPath} description={page?.remark || page?.templateKey} id={pageId} loading={entryPage.isLoading} />}
        </div>
      ) : null}
      {detail.isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading messages...")}</p>
      ) : detail.isError && detail.data === undefined ? (
        <p className="py-8 text-center text-sm text-destructive">
          {toErrorMessage(detail.error, msg("Unable to load messages."))}
        </p>
      ) : messages.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("No messages")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {messages.map((message, index) => (
            <MessageBubble
              key={message.id || `${message.turnId}-${message.seq}-${index}`}
              message={message}
              time={showMessageTime(messages, index) ? formatMessageTime(message.createdAt) : ""}
            />
          ))}
        </div>
      )}
    </PageSheet>
  );
}

function ContextCard({ label, title, description, image, id, loading }: {
  label: string;
  title?: string;
  description?: string;
  image?: string;
  id: string;
  loading: boolean;
}) {
  return (
    <Card className="gap-0 py-2.5">
      <CardContent className="flex items-center gap-3 px-3">
        {image && <img src={image} alt="" className="size-10 shrink-0 rounded-md object-cover" />}
        <div className="grid min-w-0 gap-0.5 wrap-anywhere">
          <span className="text-xs text-muted-foreground">{label}</span>
          <span className="text-sm font-medium">{title || (loading ? t("Loading...") : description || id)}</span>
          {title && description && title !== description && <span className="text-xs text-muted-foreground">{description}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

function MessageBubble({ message, time }: { message: ChatMessage; time: string }) {
  const visitor = message.role === "user";
  const card = message.kind === "card" ? readShownCard(message.card) : undefined;
  return (
    <div className={visitor ? "flex w-full justify-end" : "flex w-full justify-start"}>
      <div className={`flex min-w-0 flex-col gap-1 ${visitor ? "max-w-[80%] items-end" : "w-full items-start"}`}>
        {message.kind === "text" ? (
          <div className={`w-fit max-w-full rounded-xl bg-muted px-3 py-2 text-sm leading-relaxed wrap-break-word whitespace-pre-wrap text-foreground ${visitor ? "rounded-tr-none" : "rounded-bl-none"}`}>
            {message.text}
          </div>
        ) : card ? (
          <ChatMessageCard card={card} chrome={adminChatCardChrome} />
        ) : (
          <div className="w-fit max-w-[80%] rounded-xl rounded-bl-none bg-muted px-3 py-2 text-sm text-foreground">{t("Message")}</div>
        )}
        {time ? <time className="px-0.5 text-[10px] leading-none text-muted-foreground tabular-nums">{time}</time> : null}
      </div>
    </div>
  );
}

function readShownCard(value: unknown): ChatShownCard | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.type === "text" && typeof row.text === "string") return { type: "text", text: row.text };
  if (row.type === "image" && typeof row.image === "string" && typeof row.alt === "string") {
    return { type: "image", image: row.image, alt: row.alt, ...(typeof row.url === "string" ? { url: row.url } : {}) };
  }
  const fileUrl = sourceUrl(row.source);
  if (row.type === "file" && typeof row.image === "string" && typeof row.alt === "string" && typeof row.label === "string" && typeof row.assetType === "string" && fileUrl) {
    return { type: "file", image: row.image, alt: row.alt, label: row.label, assetType: row.assetType, source: { url: fileUrl } };
  }
  if (row.type === "link" && typeof row.url === "string" && typeof row.assetId === "string" && typeof row.alt === "string" && typeof row.description === "string") {
    return { type: "link", url: row.url, assetId: row.assetId, alt: row.alt, description: row.description, target: row.target === "_self" ? "_self" : "_blank" };
  }
  if (row.type === "rich" && typeof row.assetId === "string" && typeof row.title === "string" && typeof row.description === "string" && typeof row.url === "string" && typeof row.alt === "string") {
    return { type: "rich", assetId: row.assetId, title: row.title, description: row.description, url: row.url, alt: row.alt, target: row.target === "_self" ? "_self" : "_blank" };
  }
  if (row.type === "social" && typeof row.kind === "string" && typeof row.assetId === "string" && typeof row.alt === "string" && typeof row.title === "string" && typeof row.description === "string") {
    const reach = readReach(row.reach);
    if (reach) return { type: "social", kind: row.kind, assetId: row.assetId, alt: row.alt, title: row.title, description: row.description, reach };
  }
  if (row.type === "choice" && typeof row.text === "string" && Array.isArray(row.options)) {
    const options = labels(row.options);
    if (options) {
      const selected = Array.isArray(row.selected)
        ? row.selected.filter((item): item is string => typeof item === "string")
        : typeof row.selected === "string" ? row.selected : undefined;
      return {
        type: "choice",
        text: row.text,
        options,
        ...(row.selection === "multiple" ? { selection: "multiple" as const } : {}),
        ...(typeof row.submit === "string" && row.submit ? { submit: row.submit } : {}),
        ...(selected !== undefined && !(Array.isArray(selected) && selected.length === 0) ? { selected } : {}),
      };
    }
  }
  if (row.type === "form" && typeof row.text === "string" && Array.isArray(row.fields)) {
    const fields = readFields(row.fields);
    if (fields) {
      return {
        type: "form",
        text: row.text,
        fields,
        ...(typeof row.submit === "string" ? { submit: row.submit } : {}),
        ...(row.submitted === true ? { submitted: true } : {}),
        ...(Array.isArray(row.answers) ? { answers: readAnswers(row.answers) } : {}),
      };
    }
  }
  return undefined;
}

function sourceUrl(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" ? url : undefined;
}

function labels(value: readonly unknown[]) {
  const options: { label: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const label = (item as { label?: unknown }).label;
    if (typeof label !== "string") return undefined;
    options.push({ label });
  }
  return options;
}

function readFields(value: readonly unknown[]) {
  const fields: FormField[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as { label?: unknown; type?: unknown; placeholder?: unknown; options?: unknown };
    if (typeof row.label !== "string" || typeof row.type !== "string") return undefined;
    const options = Array.isArray(row.options) ? labels(row.options) : [];
    if (!options) return undefined;
    fields.push({
      label: row.label,
      type: row.type,
      ...(typeof row.placeholder === "string" ? { placeholder: row.placeholder } : {}),
      options,
    });
  }
  return fields;
}

function readAnswers(value: readonly unknown[]) {
  const answers: { label: string; value: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as { label?: unknown; value?: unknown };
    if (typeof row.label === "string" && typeof row.value === "string") answers.push({ label: row.label, value: row.value });
  }
  return answers;
}

function readReach(value: unknown): Extract<ChatShownCard, { type: "social" }>["reach"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as { type?: unknown; url?: unknown; target?: unknown; detail?: unknown; text?: unknown };
  if (row.type === "method" && typeof row.text === "string") return { type: "method", text: row.text };
  if (row.type === "link" && typeof row.url === "string" && typeof row.detail === "string") {
    return {
      type: "link",
      url: row.url,
      detail: row.detail,
      target: row.target === "_self" ? "_self" : "_blank",
      ...(typeof row.text === "string" ? { text: row.text } : {}),
    };
  }
  return undefined;
}

function showMessageTime(messages: readonly ChatMessage[], index: number) {
  const message = messages[index];
  if (!message) return false;
  for (let next = index + 1; next < messages.length; next += 1) {
    const following = messages[next];
    if (!following) continue;
    if (following.role !== message.role) return true;
    return !sameMinute(message.createdAt, following.createdAt);
  }
  return true;
}

function sameMinute(left: string, right: string) {
  const start = new Date(left);
  const end = new Date(right);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  return start.getFullYear() === end.getFullYear()
    && start.getMonth() === end.getMonth()
    && start.getDate() === end.getDate()
    && start.getHours() === end.getHours()
    && start.getMinutes() === end.getMinutes();
}

function formatMessageTime(value: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  return format(date, sameDay ? "HH:mm" : "MM-dd HH:mm");
}
