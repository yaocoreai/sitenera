import { withPreviewTicket } from "./preview-ticket.ts";

/** Keep later clicks on the preview marked by document root attributes, including links added after load. */
export function keepPreviewTicket(ticket: string) {
  if (!ticket) return;
  const stamp = (anchor: HTMLAnchorElement) => {
    const raw = anchor.getAttribute("href");
    if (!raw) return;
    const next = withPreviewTicket(raw, ticket, location.href);
    if (next !== raw) anchor.setAttribute("href", next);
  };
  for (const anchor of document.querySelectorAll<HTMLAnchorElement>("a[href]")) stamp(anchor);
  const stampEvent = (event: Event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (anchor) stamp(anchor);
  };
  document.addEventListener("pointerdown", stampEvent, true);
  document.addEventListener("click", stampEvent, true);
  document.addEventListener("contextmenu", stampEvent, true);
}
