const previewTicketName = "ticket";
const previewTicketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isPreviewTicket(value: string) {
  return previewTicketPattern.test(value);
}

export function previewTicketField(ticket: string | undefined): { name: string; value: string } | undefined {
  if (!ticket || !isPreviewTicket(ticket)) return undefined;
  return { name: previewTicketName, value: ticket };
}

/** Keep a same-origin preview on its theme. Non-UUID tickets, including editor tickets, are left unchanged. */
export function withPreviewTicket(href: string, ticket: string, pageUrl: string) {
  if (!isPreviewTicket(ticket) || !href || href.startsWith("#")) return href;
  let url: URL;
  try {
    url = new URL(href, pageUrl);
  } catch {
    return href;
  }
  const page = new URL(pageUrl);
  if (url.origin !== page.origin || url.searchParams.get(previewTicketName) === ticket) return href;
  url.searchParams.set(previewTicketName, ticket);
  return `${url.pathname}${url.search}${url.hash}`;
}
