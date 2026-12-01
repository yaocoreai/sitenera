import {
  verificationApi,
  type VerificationChallenge,
  type VerificationVerify,
} from "@admin/api/modules/verification";
import { msg } from "@admin/common/i18n";

const adminLoginScene = "admin-login";
export const ADMIN_PASSWORD_SCENE = "admin-password";

type SliderChallenge = Extract<VerificationChallenge, { method: "slider" }>;
type SliderVerifyInput = Extract<VerificationVerify, { method: "slider" }>;
type SliderVerifyPayload = Omit<SliderVerifyInput, "challengeId">;

function assertSliderChallenge(
  challenge: VerificationChallenge,
): asserts challenge is SliderChallenge {
  if (challenge.method !== "slider") {
    throw new Error(msg("Slider challenge payload is invalid"));
  }
}

export async function issueAdminLoginSliderChallenge(
  operationId: string,
  scene = adminLoginScene,
) {
  const response = await verificationApi.issue({
    scene,
    method: "slider",
    operationId,
  });
  assertSliderChallenge(response);
  return response;
}

export async function verifyAdminLoginSliderChallenge(
  challengeId: string,
  payload: SliderVerifyPayload,
) {
  const response = await verificationApi.verify({
    challengeId,
    ...payload,
  });
  return response.ticket;
}
