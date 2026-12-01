import type { EmailAddress, EmailEnvelope, EmailReceipt } from "./contracts.ts";

function bindingAddress(address: EmailAddress) {
  return address.name ? { email: address.email, name: address.name } : address.email;
}

type EmailBinding = {
  send(message: Omit<EmailEnvelope, "to" | "replyTo"> & {
    from: string;
    to: ReturnType<typeof bindingAddress>[];
    replyTo?: ReturnType<typeof bindingAddress>;
  }): Promise<{ messageId: string }>;
};

export function openWorkersEmail(environment: Readonly<Record<string, unknown>>) {
  const binding = environment.EMAIL as EmailBinding | undefined;
  const from = environment.EMAIL_FROM;
  if (typeof binding?.send !== "function" || typeof from !== "string" || !from.trim()) {
    throw new Error("Cloudflare Email Sending is not configured");
  }

  return async ({ to, replyTo, ...content }: EmailEnvelope): Promise<EmailReceipt> => {
    const { messageId } = await binding.send({
      ...content,
      from: from.trim(),
      to: to.map(bindingAddress),
      ...(replyTo ? { replyTo: bindingAddress(replyTo) } : {}),
    });
    return Object.freeze({ id: messageId });
  };
}
