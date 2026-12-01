const storageKey = "sitenera.chat.session";
export const chatBrowserSessionLifetime = 24 * 60 * 60 * 1000;

export type ChatBrowserSession = { ticket: string; welcomeSeen: boolean; expiresAt: number };

export function readChatBrowserSession(): ChatBrowserSession | undefined {
  try {
    const storage = window.sessionStorage;
    storage.removeItem("sitenera.chat.ticket");
    storage.removeItem("sitenera.chat.welcomeSeen");
    const raw = storage.getItem(storageKey);
    if (!raw) return;
    const session: Partial<ChatBrowserSession> | null = JSON.parse(raw);
    const now = Date.now();
    if (session && typeof session.ticket === "string" && typeof session.welcomeSeen === "boolean" &&
      typeof session.expiresAt === "number" && session.expiresAt > now && session.expiresAt <= now + chatBrowserSessionLifetime) {
      return { ticket: session.ticket, welcomeSeen: session.welcomeSeen, expiresAt: session.expiresAt };
    }
    storage.removeItem(storageKey);
  } catch {
    return;
  }
}

export function writeChatBrowserSession(session?: ChatBrowserSession) {
  try {
    if (session) window.sessionStorage.setItem(storageKey, JSON.stringify(session));
    else window.sessionStorage.removeItem(storageKey);
  } catch {
    return;
  }
}
