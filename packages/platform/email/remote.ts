import { callRemoteJson, packCapabilityCall } from "@platform/remote/client.ts";
import type { Email, EmailMessage, EmailReceipt } from "@platform/email/contracts.ts";

export function openRemoteEmail(
  environment: Readonly<Record<string, unknown>>,
): Email {
  return {
    async send(message: EmailMessage): Promise<EmailReceipt> {
      return callRemoteJson<EmailReceipt>(
        environment,
        packCapabilityCall("email", "send", [message]),
      );
    },
  };
}
