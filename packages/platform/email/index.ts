import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { EmailTransport } from "@platform/email/contracts.ts";

export async function openEmail(
  deployment: Exclude<ServiceDeployment, "workers">,
): Promise<EmailTransport> {
  if (deployment === "container") {
    const { openEmail: openContainerEmail } = await import("./container.ts");
    return openContainerEmail();
  }
  const { openEmail: openStandaloneEmail } = await import("./standalone.ts");
  return openStandaloneEmail();
}
