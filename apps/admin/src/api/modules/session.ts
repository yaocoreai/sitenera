import { requestService } from "../http/function";

export type AdminSession = Readonly<{
  user: Readonly<{ id: string; account: string; name: string }>;
  session: Readonly<{
    id: string;
    account: string;
    expiresAt: string;
    variables: Readonly<Record<string, unknown>>;
  }>;
}>;

export type AdminSessionCreate = Readonly<{
  identifier: string;
  password: string;
  verificationTicket: string;
  deviceId?: string;
  deviceName?: string | null;
  clientType?: string;
  variables?: Readonly<Record<string, unknown>>;
}>;

export const sessionApi = {
  read: () => requestService<AdminSession>("GET", "public/admin-session/read"),
  create: (input: AdminSessionCreate) =>
    requestService<AdminSession>("POST", "public/admin-session/create", input),
  delete: () => requestService<{ loggedOut: true }>("DELETE", "public/admin-session/delete"),
};
