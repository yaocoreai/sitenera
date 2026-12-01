import type { PagePayload } from "@platform/theme/payload.ts";
import { editorTicket } from "@platform/theme/editor-ticket.ts";
import { themePreviewContext } from "@platform/theme/surface.ts";
import { imageField } from "@platform/theme/ui/media.ts";
import type { ChatWindowProps } from "./contract.ts";

export type ChatPage = {
  locale: { code: string };
  site?: { id?: string };
  preview?: true;
  previewTicket?: string;
  route?: { path: string };
};

export type ChatCopy = {
  title: string;
  open: string;
  close: string;
  send: string;
  placeholder: string;
  pending: string;
  error?: string;
};

export type ChatAppearance = {
  name: string;
  launcherIcon: string;
  closeIcon: string;
  avatar: string;
};

export function isChatPreview(url: URL) {
  return themePreviewContext(url).surface === "section";
}

export function chatWindowAppearance(payload: PagePayload, setting: Readonly<Record<string, unknown>>, name: string): ChatAppearance {
  const icon = (id: string) => imageField(payload, setting[id]).src;
  return {
    name,
    launcherIcon: icon("launcher"),
    closeIcon: icon("closeIcon"),
    avatar: icon("avatar"),
  };
}

export function readChatWindow(payload: ChatPage, url: URL, copy: ChatCopy, appearance: ChatAppearance, request?: Request): ChatWindowProps | undefined {
  const { surface, isPreview } = themePreviewContext(url, payload);
  if (surface === "section") return undefined;
  return {
    locale: payload.locale.code,
    title: appearance.name || copy.title,
    openLabel: copy.open,
    closeLabel: copy.close,
    sendLabel: copy.send,
    placeholder: copy.placeholder,
    pendingLabel: copy.pending,
    errorLabel: copy.error,
    launcherIcon: appearance.launcherIcon,
    closeIcon: appearance.closeIcon,
    avatar: appearance.avatar,
    preview: isPreview,
    ...(isPreview ? {
      previewTicket: surface === "ticket" ? payload.previewTicket : request ? editorTicket(request) : undefined,
      previewPath: payload.route?.path,
    } : {}),
  };
}
