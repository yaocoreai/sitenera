import { cmsApi } from '@admin/api/modules/cms';
import { msg } from "@admin/common/i18n";

export type WebEditorTicket = Readonly<{
  ticket: string;
  webOrigin: string;
  permissions: readonly string[];
  issuedAt: string;
  expiresAt: string;
}>;

const tickets = new Map<string, WebEditorTicket>();
const pending = new Map<string, Promise<WebEditorTicket>>();

export function getWebEditorTicketRefreshAt(ticket: WebEditorTicket) {
  const issuedAt = Date.parse(ticket.issuedAt);
  const expiresAt = Date.parse(ticket.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt <= issuedAt) throw new Error(msg('Invalid Web Editor ticket lifetime'));
  return issuedAt + (expiresAt - issuedAt) * 0.6;
}

export async function getWebEditorTicket(webOrigin: string): Promise<WebEditorTicket> {
  const cached = tickets.get(webOrigin);
  if (cached && getWebEditorTicketRefreshAt(cached) > Date.now()) return cached;
  const current = pending.get(webOrigin);
  if (current) return current;
  const request = cmsApi.theme["editor-ticket"].issue({ webOrigin, expiresInSeconds: 900 }).then((value: unknown) => {
    const ticket = readEditorTicket(value, webOrigin);
    tickets.set(webOrigin, ticket);
    return ticket;
  }).finally(() => pending.delete(webOrigin));
  pending.set(webOrigin, request);
  return request;
}

function readEditorTicket(value: unknown, webOrigin: string): WebEditorTicket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('Invalid Web Editor ticket response'));
  const record = value as Record<string, unknown>;
  const permissions = record.permissions;
  if (
    record.webOrigin !== webOrigin
    || typeof record.ticket !== 'string'
    || typeof record.issuedAt !== 'string'
    || typeof record.expiresAt !== 'string'
    || !isStringList(permissions)
    || !permissions.includes('setting')
    || !permissions.includes('preview')
  ) throw new Error(msg('Invalid Web Editor ticket response'));
  const ticket: WebEditorTicket = {
    ticket: record.ticket,
    webOrigin,
    permissions,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
  };
  getWebEditorTicketRefreshAt(ticket);
  return ticket;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
