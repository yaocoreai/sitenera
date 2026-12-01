import { useRef, useState } from "react";
import type { VerifyParam } from "rc-slider-captcha";

import {
  issueSliderChallenge,
  refreshSliderChallenge,
  verifySliderChallenge,
  type PublicChallengeScene,
} from "./api.ts";
import * as sliderChallenge from "./slider-challenge.tsx";

const tipText = Object.freeze({
  default: "Slide to complete the puzzle",
  loading: "Loading verification…",
  verifying: "Verifying…",
  success: "Verified",
  error: "Verification failed. Try again.",
  errors: "Too many failures. Click to retry.",
  loadFailed: "Verification could not be prepared. Click to retry.",
});

export function SliderChallenge({
  scene,
  operationId,
  availableWidth,
  onVerified,
}: Readonly<{
  scene: PublicChallengeScene;
  operationId: string;
  availableWidth: number;
  onVerified(ticket: string): void;
}>) {
  const challengeId = useRef("");
  const [bgSize, setBgSize] = useState({ width: 320, height: 160 });
  const [puzzleWidth, setPuzzleWidth] = useState(60);
  const scale = Math.min(1, availableWidth / bgSize.width);

  async function request() {
    const issued = challengeId.current
      ? await refreshSliderChallenge(challengeId.current)
      : await issueSliderChallenge(scene, operationId);
    challengeId.current = issued.challengeId;
    setBgSize({ width: issued.slider.bgSize.width, height: issued.slider.bgSize.height });
    setPuzzleWidth(issued.slider.puzzleSize.width);
    return { bgUrl: issued.slider.bgUrl, puzzleUrl: issued.slider.puzzleUrl };
  }

  async function verify(data: VerifyParam) {
    const current = challengeId.current;
    if (!current) throw new Error("Verification challenge is not ready.");
    const ticket = await verifySliderChallenge(current, { x: data.x / scale, y: data.y / scale });
    challengeId.current = "";
    onVerified(ticket);
  }

  return (
    <sliderChallenge.SliderChallenge
      mode="embed"
      bgSize={{ width: bgSize.width * scale, height: bgSize.height * scale }}
      puzzleSize={{ width: puzzleWidth * scale, left: 0 }}
      request={request}
      onVerify={verify}
      tipText={tipText}
      limitErrorCount={5}
    />
  );
}
