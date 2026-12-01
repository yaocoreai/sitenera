export type EmailAddress = Readonly<{
  email: string;
  name?: string;
}>;

export type EmailMessage = Readonly<{
  purpose: string;
  to: EmailAddress | readonly EmailAddress[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: EmailAddress;
}>;

export type EmailEnvelope = Readonly<{
  to: readonly EmailAddress[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: EmailAddress;
}>;

export type EmailReceipt = Readonly<{
  id: string;
}>;

export type EmailAccount = Readonly<{
  host: string;
  port: number;
  security: "tls";
  username: string;
  from: Readonly<{ email: string; name: string }>;
}>;

export type EmailAccountConfig = EmailAccount & Readonly<{
  password: string;
}>;

export type EmailSubmission = Readonly<{
  account: EmailAccount;
  password: string;
  message: EmailEnvelope;
}>;

export type EmailTransport = Readonly<{
  send(input: EmailSubmission): Promise<EmailReceipt>;
}>;

export interface Email {
  send(message: EmailMessage): Promise<EmailReceipt>;
}
