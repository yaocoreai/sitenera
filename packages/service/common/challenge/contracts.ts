import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { CryptoService } from "../crypto/contracts.ts";
import type { Email } from "../email/contracts.ts";

export type ChallengeMethod = "slider-only" | "slider" | "email";
export type InteractiveChallengeMethod = "slider-only" | "slider";
export type CodeChallengeMethod = Exclude<ChallengeMethod, InteractiveChallengeMethod>;

export type ChallengeIssueInput =
  | Readonly<{ scene: string; method: "slider-only"; operationId: string }>
  | Readonly<{ scene: string; method: "slider"; operationId: string }>
  | Readonly<{
      scene: string;
      method: "email";
      operationId: string;
      email: string;
      clientKey: string;
    }>;

export type ChallengeVerifyInput =
  | Readonly<{
      method: "slider-only" | "slider";
      responseX: number;
      responseY?: number;
      duration?: number;
      targetType?: string;
      trail?: readonly (readonly [number, number])[];
    }>
  | Readonly<{ method: "email"; code: string }>;

type ChallengeResultBase = Readonly<{
  challengeId: string;
  scene: string;
  expiresAt: string;
}>;

export type ChallengeResult =
  | (ChallengeResultBase & Readonly<{
      method: "slider-only";
      sliderOnly: Readonly<{
        minDurationMs: number;
        maxDurationMs: number;
        minTrailPoints: number;
        minDistance: number;
      }>;
    }>)
  | (ChallengeResultBase & Readonly<{
      method: "slider";
      slider: Readonly<{
        bgUrl: string;
        puzzleUrl: string;
        bgSize: Readonly<{ width: number; height: number }>;
        puzzleSize: Readonly<{ width: number; height: number }>;
        tolerance: number;
      }>;
    }>)
  | (ChallengeResultBase & Readonly<{
      method: "email";
      retryAfterSeconds: number;
      emailMasked: string;
    }>);

export type ChallengeTicketResult = Readonly<{
  verified: true;
  ticket: string;
  scene: string;
  method: ChallengeMethod;
  expiresAt: string;
}>;

export type ChallengeTicketReceipt = Readonly<{
  challengeId: string;
  scene: string;
  method: ChallengeMethod;
  expiresAt: string;
}>;

export type Challenge = Readonly<{
  describe(): Readonly<{ methods: readonly ChallengeMethod[] }>;
  issue(input: ChallengeIssueInput): Promise<ChallengeResult>;
  refresh(
    challengeId: string,
    method: ChallengeMethod,
    operationId: string,
    clientKey: string,
  ): Promise<ChallengeResult>;
  verify(challengeId: string, input: ChallengeVerifyInput): Promise<ChallengeTicketResult>;
  readTicket(
    expectation: Readonly<{
      scene: string;
      method: ChallengeMethod;
      subject?: string;
    }>,
    ticket: string,
  ): Promise<ChallengeTicketReceipt>;
  consumeTicket(
    expectation: Readonly<{
      scene: string;
      method: ChallengeMethod;
      subject?: string;
    }>,
    ticket: string,
  ): Promise<ChallengeTicketReceipt>;
}>;

export type ChallengeProvider = Readonly<{
  method: ChallengeMethod;
  normalizeSubject?: (subject: string) => string;
  issue(input: ChallengeIssueInput): Promise<ChallengeResult>;
  refresh(
    challengeId: string,
    operationId: string,
    clientKey: string,
  ): Promise<ChallengeResult>;
  verify(challengeId: string, input: ChallengeVerifyInput): Promise<ChallengeTicketResult>;
}>;

export type ChallengeProviderModule = Readonly<{
  createChallengeProvider(dependencies: ChallengeDependencies): ChallengeProvider;
}>;

export type ChallengeProviderDefinition = Readonly<{
  method: ChallengeMethod;
  load(): Promise<ChallengeProviderModule>;
}>;

export type ChallengeDependencies = Readonly<{
  database: Database;
  crypto: CryptoService;
  config: Pick<Config, "get">;
  email(): Promise<Email>;
}>;
