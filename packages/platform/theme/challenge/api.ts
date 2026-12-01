export type PublicChallengeScene =
  | "admin-login"
  | "member-login"
  | "survey-submit"
  | "comment-create"
  | "admin-email"
  | "member-email"
  | "admin-password";

type SliderIssue = Readonly<{
  method: "slider";
  scene: PublicChallengeScene;
  operationId: string;
}>;

type SliderChallenge = Readonly<{
  method: "slider";
  challengeId: string;
  scene: string;
  expiresAt: string;
  slider: Readonly<{
    bgUrl: string;
    puzzleUrl: string;
    tolerance: number;
    bgSize: Readonly<{ width: number; height: number }>;
    puzzleSize: Readonly<{ width: number; height: number }>;
  }>;
}>;

export type ThemeChallengeOutcome = "ticket" | "cancelled" | "failed" | "unavailable";

export type ThemeChallengeResult = Readonly<{
  ticket: string;
  outcome: ThemeChallengeOutcome;
}>;

const issueEndpoint = "/_/public/challenge/issue";
const refreshEndpoint = "/_/public/challenge/refresh";
const verifyEndpoint = "/_/public/challenge/verify";

export function sliderIssueBody(scene: PublicChallengeScene, operationId: string): SliderIssue {
  return { scene, method: "slider", operationId };
}

export function sliderRefreshBody(challengeId: string, operationId: string) {
  return { challengeId, method: "slider" as const, operationId };
}

export function sliderVerifyBody(challengeId: string, point: Readonly<{ x: number; y: number }>) {
  return {
    challengeId,
    method: "slider" as const,
    responseX: point.x,
    responseY: point.y,
  };
}

export function readSliderIssued(value: unknown): SliderChallenge | undefined {
  if (!isRecord(value) || value.method !== "slider" || typeof value.challengeId !== "string") return undefined;
  if (typeof value.scene !== "string" || typeof value.expiresAt !== "string") return undefined;
  const slider = value.slider;
  if (!isRecord(slider) || typeof slider.bgUrl !== "string" || !slider.bgUrl) return undefined;
  if (typeof slider.puzzleUrl !== "string" || typeof slider.tolerance !== "number") return undefined;
  const bgSize = slider.bgSize;
  const puzzleSize = slider.puzzleSize;
  if (!isSize(bgSize) || !isSize(puzzleSize)) return undefined;
  return value as SliderChallenge;
}

export function readSliderTicket(value: unknown): string {
  if (!isRecord(value) || value.verified !== true || value.method !== "slider") return "";
  return typeof value.ticket === "string" ? value.ticket : "";
}

export async function issueSliderChallenge(scene: PublicChallengeScene, operationId: string) {
  const issued = readSliderIssued(await postChallenge(issueEndpoint, sliderIssueBody(scene, operationId)));
  if (!issued) throw new Error("Could not start the check.");
  return issued;
}

export async function refreshSliderChallenge(challengeId: string) {
  const issued = readSliderIssued(await postChallenge(refreshEndpoint, sliderRefreshBody(challengeId, crypto.randomUUID())));
  if (!issued) throw new Error("Could not start the check.");
  return issued;
}

export async function verifySliderChallenge(challengeId: string, point: Readonly<{ x: number; y: number }>) {
  const ticket = readSliderTicket(await postChallenge(verifyEndpoint, sliderVerifyBody(challengeId, point)));
  if (!ticket) throw new Error("The check did not pass.");
  return ticket;
}

async function postChallenge(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = await response.json().catch(() => undefined) as {
    data?: unknown;
    error?: { message?: string } | null;
  } | undefined;
  if (!response.ok || !parsed || parsed.error || parsed.data == null) {
    throw new Error(parsed?.error?.message || "Challenge failed");
  }
  return parsed.data;
}

function isSize(value: unknown): value is Readonly<{ width: number; height: number }> {
  return isRecord(value) && typeof value.width === "number" && typeof value.height === "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
