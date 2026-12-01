import { isSmtpAddress } from "../email/service.ts";
import { emailPurposes } from "../email/contracts.ts";
import type { ChallengeDependencies } from "./contracts.ts";
import { createCodeChallengeProvider, type CodeChallengeContext } from "./code.ts";
import { ChallengeInputError } from "./errors.ts";
import { readChallengeEmailTemplate, renderChallengeEmailTemplate } from "./template.ts";

export function createChallengeProvider(dependencies: ChallengeDependencies) {
  return createCodeChallengeProvider(dependencies, {
    method: "email",
    resolveIssue(input) {
      if (input.method !== "email") throw new ChallengeInputError();
      return Object.freeze({
        scene: input.scene,
        subject: normalizeEmail(input.email),
        clientKey: input.clientKey,
      });
    },
    normalizeSubject: normalizeEmail,
    maskSubject: maskEmail,
    subjectProtectionPurpose: "challenge.email-address",
    async deliver(input: CodeChallengeContext) {
      const template = await readChallengeEmailTemplate(dependencies.config);
      const values = Object.freeze({
        code: input.code,
        expiresInMinutes: String(input.expiresInMinutes),
      });
      const email = await dependencies.email();
      await email.send({
        purpose: emailPurposes.challenge,
        to: { email: input.subject },
        subject: renderChallengeEmailTemplate(template.subject, values),
        text: renderChallengeEmailTemplate(template.text, values),
        html: renderChallengeEmailTemplate(template.html, values),
      });
    },
    challengeResult(input) {
      if (input.method !== "email") throw new TypeError("Email challenge method mismatch");
      return Object.freeze({
        challengeId: input.challengeId,
        scene: input.scene,
        method: "email" as const,
        expiresAt: input.expiresAt,
        retryAfterSeconds: input.retryAfterSeconds,
        emailMasked: input.subjectMasked,
      });
    },
  });
}

function normalizeEmail(value: string) {
  const email = value.trim().toLowerCase();
  if (!isSmtpAddress(email)) throw new ChallengeInputError("Challenge failed");
  return email;
}

function maskEmail(value: string) {
  const [local, domain] = value.split("@");
  return `${local!.slice(0, 1)}***@${domain}`;
}
