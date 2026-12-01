import type { EmailTransport } from "@platform/email/contracts.ts";

export function createEmailTransport(send: EmailTransport["send"]): EmailTransport {
  let tail: Promise<void> = Promise.resolve();
  return {
    send(input) {
      const run = tail.then(() => send(input));
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}

export async function openEmail(): Promise<EmailTransport> {
  return createEmailTransport(async (input) => {
    const { sendSmtp } = await import("./smtp.ts");
    return sendSmtp(input);
  });
}
