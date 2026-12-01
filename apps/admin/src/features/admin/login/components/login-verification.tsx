import { useRef } from "react";

import { SliderChallenge } from "@admin/common/ui/slider-challenge";
import {
  issueAdminLoginSliderChallenge,
  verifyAdminLoginSliderChallenge,
} from "../lib/verification";
import {
  LOGIN_VERIFICATION_BG_SIZE,
  LOGIN_VERIFICATION_MODE,
  LOGIN_VERIFICATION_PUZZLE_SIZE,
  LOGIN_VERIFICATION_TIP_TEXT,
} from "../lib/verification-ui";
import { msg } from "@admin/common/i18n";

type SliderVerificationData = Readonly<{
  x: number;
  y: number;
}>;

type SliderImages = Readonly<{
  bgUrl: string;
  puzzleUrl: string;
}>;

export function LoginVerification({
  onVerified,
  scene,
}: Readonly<{
  onVerified(ticket: string): void;
  scene?: string;
}>) {
  const challengeId = useRef("");
  const pending = useRef<Promise<SliderImages> | null>(null);

  function requestChallenge() {
    if (pending.current) return pending.current;
    const next = issueAdminLoginSliderChallenge(crypto.randomUUID(), scene)
      .then((challenge) => {
        challengeId.current = challenge.challengeId;
        return {
          bgUrl: challenge.slider.bgUrl,
          puzzleUrl: challenge.slider.puzzleUrl,
        };
      })
      .finally(() => {
        if (pending.current === next) pending.current = null;
      });
    pending.current = next;
    return next;
  }

  async function verify(data: SliderVerificationData) {
    if (!challengeId.current) {
      throw new Error(msg("Verification challenge is not ready."));
    }
    try {
      const ticket = await verifyAdminLoginSliderChallenge(
        challengeId.current,
        {
          method: "slider",
          responseX: data.x,
          responseY: data.y,
        },
      );
      challengeId.current = "";
      onVerified(ticket);
    } catch (error) {
      challengeId.current = "";
      throw error;
    }
  }

  return (
    <div className="w-full max-w-[320px]">
      <SliderChallenge
        mode={LOGIN_VERIFICATION_MODE}
        bgSize={LOGIN_VERIFICATION_BG_SIZE}
        puzzleSize={LOGIN_VERIFICATION_PUZZLE_SIZE}
        request={requestChallenge}
        onVerify={verify}
        tipText={LOGIN_VERIFICATION_TIP_TEXT}
      />
    </div>
  );
}
