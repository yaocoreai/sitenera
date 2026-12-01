import { profileApi } from "@admin/api/modules/profile";
import { verificationApi } from "@admin/api/modules/verification";
import { msg } from "@admin/common/i18n";

const adminEmailScene = "admin-email";

export async function sendAdminEmailCode(input: Readonly<{
  email: string;
  operationId: string;
  challengeId?: string;
}>) {
  const issued = input.challengeId
    ? await verificationApi.refresh({
        challengeId: input.challengeId,
        method: "email",
        operationId: input.operationId,
      })
    : await verificationApi.issue({
        scene: adminEmailScene,
        method: "email",
        email: input.email,
        operationId: input.operationId,
      });
  if (issued.method !== "email") throw new Error(msg("Email challenge payload is invalid"));
  return issued;
}

export async function verifyAdminEmailCode(challengeId: string, code: string) {
  const verified = await verificationApi.verify({
    challengeId,
    method: "email",
    code,
  });
  return verified.ticket;
}

export function changeCurrentAdminEmail(input: Readonly<{
  email: string;
  verificationTicket: string;
  currentVerificationTicket?: string;
  currentPassword?: string;
}>) {
  return profileApi.email(input);
}
