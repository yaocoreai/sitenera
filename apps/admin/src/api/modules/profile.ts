import { requestService } from "../http/function";

export type AdminProfile = Readonly<{
  id: string;
  account: string;
  name: string;
  email?: string;
  status: string;
  opsAccess: boolean;
  opsKeyHint?: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type AdminPasswordCode = Readonly<{
  accepted: true;
  challengeId?: string;
  retryAfterSeconds?: number;
  expiresAt?: string;
  emailMasked?: string;
}>;

export const profileApi = {
  read: () => requestService<AdminProfile>("GET", "admin/admin-profile/read"),
  update: (input: Readonly<{ name?: string; account?: string }>) =>
    requestService<AdminProfile>("PATCH", "admin/admin-profile/update", input),
  email: (input: Readonly<{
    email: string;
    verificationTicket: string;
    currentVerificationTicket?: string;
    currentPassword?: string;
  }>) => requestService<AdminProfile>("POST", "admin/admin-profile/email", input),
  password: (input: Readonly<{ currentPassword: string; password: string }>) =>
    requestService<AdminProfile>("POST", "admin/admin-profile/password", input),
  ops: (input: Readonly<{ enabled: boolean }>) =>
    requestService<AdminProfile>("POST", "admin/admin-profile/ops", input),
  opsKey: () => requestService<AdminProfile & { opsKey: string }>("POST", "admin/admin-profile/ops-key"),
  requestPasswordReset: (input: Readonly<{ email: string }>) =>
    requestService<{ accepted: true }>("POST", "public/admin-profile/password-request", input),
  requestPasswordCode: (input: Readonly<{ email: string; verificationTicket: string }>) =>
    requestService<AdminPasswordCode>("POST", "public/admin-profile/password-code", input),
  resetPassword: (
    input:
      | Readonly<{ credential: string; password: string }>
      | Readonly<{ email: string; verificationTicket: string; password: string }>,
  ) => requestService<{ updated: true }>("POST", "public/admin-profile/password-reset", input),
};
