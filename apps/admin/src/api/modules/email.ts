import { requestService } from "../http/function";

export type EmailAccount = Readonly<{
  type?: "smtp";
  host: string;
  port: number;
  security: "tls";
  username: string;
  password: string;
  from: Readonly<{ email: string; name: string }>;
  visibility: "private" | "public";
  version: number;
  updatedAt: string;
}>;

export type CloudflareEmailAccount = Readonly<{
  type: "cloudflare";
  from: string | null;
  configured: boolean;
}>;

export type EmailAccountUpdate = Readonly<{
  host: string;
  port: number;
  security: "tls";
  username: string;
  password: string;
  from: Readonly<{ email: string; name: string }>;
}>;

export type EmailTestMessage = Readonly<{
  to: string;
  subject: string;
  text: string;
}>;

export type EmailTestReceipt = Readonly<{
  id: string;
}>;

export type EmailUsage = Readonly<{
  stats: Readonly<{
    sends: number;
    purposes: number;
    lastSentAt: string | null;
  }>;
  purposes: readonly Readonly<{
    key: string;
    sends: number;
    updatedAt: string;
  }>[];
}>;

export const emailApi = {
  read: () => requestService<EmailAccount | CloudflareEmailAccount>("GET", "admin/email/read"),
  overview: () => requestService<EmailUsage>("GET", "admin/email/overview"),
  update: (input: EmailAccountUpdate) =>
    requestService<EmailAccount>("PATCH", "admin/email/update", input),
  test: (input: EmailTestMessage) =>
    requestService<EmailTestReceipt>("POST", "admin/email/test", input),
};
