export type {
  Email,
  EmailAccount,
  EmailAccountConfig,
  EmailAddress,
  EmailEnvelope,
  EmailMessage,
  EmailReceipt,
  EmailSubmission,
  EmailTransport,
} from "@platform/email/contracts.ts";

export const emailPurposes = Object.freeze({
  challenge: "challenge",
  adminPasswordReset: "admin.password-reset",
  memberPasswordReset: "member.password-reset",
  surveySubmitter: "survey.submitter",
  surveyAdmin: "survey.admin",
  chatFormAdmin: "chat.form.admin",
  adminTest: "admin.test",
});
