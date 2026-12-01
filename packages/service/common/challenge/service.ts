import type {
  Challenge,
  ChallengeDependencies,
  ChallengeIssueInput,
  ChallengeMethod,
  ChallengeProviderDefinition,
  ChallengeVerifyInput,
} from "./contracts.ts";
import { ChallengeTicketError } from "./errors.ts";
import { createChallengeProviderRegistry } from "./registry.ts";
import { consumeChallengeTicket, readPendingChallengeTicket } from "./ticket.ts";

export function createChallengeService(
  input: Readonly<{
    dependencies: ChallengeDependencies;
    providers: readonly ChallengeProviderDefinition[];
  }>,
): Challenge {
  const registry = createChallengeProviderRegistry(input.providers, input.dependencies);
  return Object.freeze({
    describe: () => Object.freeze({ methods: registry.methods() }),
    async issue(issueInput: ChallengeIssueInput) {
      return (await registry.resolve(issueInput.method)).issue(issueInput);
    },
    async refresh(
      challengeId: string,
      method: ChallengeMethod,
      operationId: string,
      clientKey: string,
    ) {
      return (await registry.resolve(method)).refresh(challengeId, operationId, clientKey);
    },
    async verify(challengeId: string, verifyInput: ChallengeVerifyInput) {
      return (await registry.resolve(verifyInput.method)).verify(challengeId, verifyInput);
    },
    async readTicket(expectation, ticket) {
      const pending = await readPendingChallengeTicket(
        input.dependencies,
        await ticketExpectation(registry, expectation),
        ticket,
      );
      return Object.freeze({
        challengeId: pending.challengeId,
        scene: pending.scene,
        method: pending.method,
        expiresAt: pending.expiresAt,
      });
    },
    async consumeTicket(expectation, ticket) {
      return consumeChallengeTicket(
        input.dependencies,
        await ticketExpectation(registry, expectation),
        ticket,
      );
    },
  });
}

async function ticketExpectation(
  registry: { resolve(method: ChallengeMethod): Promise<{ normalizeSubject?: (subject: string) => string }> },
  expectation: Readonly<{ scene: string; method: ChallengeMethod; subject?: string }>,
) {
  const provider = await registry.resolve(expectation.method);
  let subject: string | undefined;
  try {
    subject = expectation.subject === undefined
      ? undefined
      : provider.normalizeSubject?.(expectation.subject);
  } catch (error) {
    throw new ChallengeTicketError("Challenge ticket is invalid", { cause: error });
  }
  if (expectation.subject !== undefined && subject === undefined) throw new ChallengeTicketError();
  return { ...expectation, subject };
}

export { ChallengeInputError, ChallengeRateLimitError, ChallengeTicketError } from "./errors.ts";
export { challengeClientKey } from "./quota.ts";
export { adminPasswordResetScene } from "./scenes.ts";
