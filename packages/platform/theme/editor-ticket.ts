export function editorTicket(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get("ticket");
  if (query) return query;
  const header = request.headers.get("x-editor-ticket");
  if (header) return header;
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) return authorization.slice(7).trim();
  return "";
}
