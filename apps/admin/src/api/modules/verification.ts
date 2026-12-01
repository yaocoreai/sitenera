import { requestService } from "../http/function";

export type VerificationChallenge =
  | Readonly<{
      challengeId: string;
      scene: string;
      expiresAt: string;
      method: "slider-only";
      sliderOnly: Readonly<{
        minDurationMs: number;
        maxDurationMs: number;
        minTrailPoints: number;
        minDistance: number;
      }>;
    }>
  | Readonly<{
      challengeId: string;
      scene: string;
      expiresAt: string;
      method: "slider";
      slider: Readonly<{
        bgUrl: string;
        puzzleUrl: string;
        bgSize: Readonly<{ width: number; height: number }>;
        puzzleSize: Readonly<{ width: number; height: number }>;
        tolerance: number;
      }>;
    }>
  | Readonly<{
      challengeId: string;
      scene: string;
      expiresAt: string;
      method: "email";
      retryAfterSeconds: number;
      emailMasked: string;
    }>;

export type VerificationIssue =
  | Readonly<{ scene: string; method?: "slider-only"; operationId: string }>
  | Readonly<{ scene: string; method: "slider"; operationId: string }>
  | Readonly<{
      scene: string;
      method: "email";
      email: string;
      operationId: string;
      verificationTicket?: string;
    }>;

export type VerificationVerify =
  | Readonly<{
      challengeId: string;
      method: "slider-only";
      duration: number;
      responseX: number;
      responseY?: number;
      targetType?: string;
      trail: readonly (readonly [number, number])[];
    }>
  | Readonly<{ challengeId: string; method: "slider"; responseX: number; responseY?: number }>
  | Readonly<{ challengeId: string; method: "email"; code: string }>;

export type VerificationTicket = Readonly<{
  verified: true;
  ticket: string;
  scene: string;
  method: "slider-only" | "slider" | "email";
  expiresAt: string;
}>;

export const verificationApi = {
  issue: (input: VerificationIssue) =>
    requestService<VerificationChallenge>("POST", "public/challenge/issue", input),
  refresh: (input: Readonly<{
    challengeId: string;
    method: "slider-only" | "slider" | "email";
    operationId: string;
  }>) => requestService<VerificationChallenge>("POST", "public/challenge/refresh", input),
  verify: (input: VerificationVerify) =>
    requestService<VerificationTicket>("POST", "public/challenge/verify", input),
};
