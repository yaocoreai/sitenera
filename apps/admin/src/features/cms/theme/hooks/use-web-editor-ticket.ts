import { useEffect, useState } from 'react';
import { SERVICE_ORIGIN } from '@admin/api/http/origin';
import { getWebEditorTicket, getWebEditorTicketRefreshAt, type WebEditorTicket } from '../data/editor-ticket';
import { msg } from "@admin/common/i18n";

export function useWebEditorTicket() {
  const webOrigin = SERVICE_ORIGIN;
  const [state, setState] = useState<Readonly<{ ticket?: WebEditorTicket; error?: string }>>({});
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 5_000;
    const load = async () => {
      try {
        const ticket = await getWebEditorTicket(webOrigin);
        if (!active) return;
        setState({ ticket });
        retryDelay = 5_000;
        const refreshIn = Math.max(1_000, getWebEditorTicketRefreshAt(ticket) - Date.now());
        timer = setTimeout(load, refreshIn);
      } catch (error) {
        if (!active) return;
        const message = error instanceof Error ? error.message : msg('Unable to authorize Web Editor');
        setState((current) => current.ticket && Date.parse(current.ticket.expiresAt) > Date.now()
          ? { ticket: current.ticket, error: message }
          : { error: message });
        timer = setTimeout(load, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    };
    void load();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [webOrigin]);
  return state;
}
