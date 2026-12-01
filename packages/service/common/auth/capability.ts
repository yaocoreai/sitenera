import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { CryptoService } from "../crypto/contracts.ts";
import type { AuthService } from "./service.ts";

export async function createAuth(app: BaseAppContext): Promise<AuthService> {
  const host = app as BaseAppContext & {
    crypto(): Promise<CryptoService>;
    cache(): Promise<Cache>;
  };
  const { createAuthService } = await import("./service.ts");
  return createAuthService({
    crypto: await host.crypto(),
    cache: await host.cache(),
  });
}
