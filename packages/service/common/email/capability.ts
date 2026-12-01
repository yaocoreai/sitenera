import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { BaseAppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import { emailAccountIdentity, emailAccountKey, parseEmailAccount } from "./account.ts";
import type { Email, EmailEnvelope, EmailSubmission } from "./contracts.ts";

type EmailHost = BaseAppContext & {
  config(): Promise<Config>;
  database(): Promise<Database>;
};

export async function createEmail(app: BaseAppContext): Promise<Email> {
  if (isRemoteProxyEnabled(app.platform.environment)) {
    const { openRemoteEmail } = await import("@platform/email/remote.ts");
    return openRemoteEmail(app.platform.environment);
  }
  const deliver = await openDelivery(app);
  const [{ createEmailService }, { createEmailUsageStore }] = await Promise.all([
    import("./service.ts"),
    import("./usage.ts"),
  ]);
  return createEmailService({
    deliver,
    usage: createEmailUsageStore(() => (app as EmailHost).database()),
  });
}

async function openDelivery(app: BaseAppContext) {
  const { deployment, environment } = app.platform;
  if (deployment === "workers") {
    const { openWorkersEmail } = await import("@platform/email/workers.ts");
    return openWorkersEmail(environment);
  }

  const { openEmail } = await import("@platform/email/index.ts");
  const transport = await openEmail(deployment);
  await loadEmailSubmission(app);
  return async (message: EmailEnvelope) =>
    transport.send({ ...await loadEmailSubmission(app), message });
}

export async function loadEmailSubmission(
  app: BaseAppContext,
): Promise<Pick<EmailSubmission, "account" | "password">> {
  const config = await (app as EmailHost).config();
  const record = await config.get(emailAccountKey);
  if (!record) throw new Error("Email account is not configured");
  if (record.visibility !== "private") throw new Error("Email account must be private");
  const value = record.value;
  const stored = parseEmailAccount(value);
  return { account: emailAccountIdentity(stored), password: stored.password };
}
