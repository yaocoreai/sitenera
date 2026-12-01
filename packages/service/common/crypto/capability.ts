import type { BaseAppContext } from "../app/context.ts";
import type { CryptoService } from "./contracts.ts";

export async function createCrypto(app: Pick<BaseAppContext, "secrets">): Promise<CryptoService> {
  const { createCryptoService } = await import("./service.ts");
  return createCryptoService({
    appKey: app.secrets.appKey,
    opsKey: app.secrets.opsKey,
    domainKeys: app.secrets.cryptoDomainKeys,
  });
}
