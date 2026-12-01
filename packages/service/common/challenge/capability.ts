import type { BaseAppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { CryptoService } from "../crypto/contracts.ts";
import type { Email } from "../email/contracts.ts";
import type { Challenge } from "./contracts.ts";

export async function createChallenge(app: BaseAppContext): Promise<Challenge> {
  const host = app as BaseAppContext & {
    database(): Promise<Database>;
    crypto(): Promise<CryptoService>;
    config(): Promise<Config>;
    email(): Promise<Email>;
  };
  const { createChallengeService } = await import("./service.ts");
  const { challengeProviders } = await import("./providers.ts");
  return createChallengeService({
    dependencies: {
      database: await host.database(),
      crypto: await host.crypto(),
      config: await host.config(),
      email: () => host.email(),
    },
    providers: challengeProviders,
  });
}
