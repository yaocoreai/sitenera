import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  readSliderIssued,
  readSliderTicket,
  sliderIssueBody,
  sliderRefreshBody,
  sliderVerifyBody,
} from "@platform/theme/challenge/api.ts";

const issued = {
  challengeId: "22222222-2222-4222-8222-222222222222",
  scene: "comment-create",
  method: "slider",
  expiresAt: "2026-01-01T00:00:00.000Z",
  slider: {
    bgUrl: "data:image/svg+xml,bg",
    puzzleUrl: "data:image/svg+xml,piece",
    bgSize: { width: 320, height: 160 },
    puzzleSize: { width: 60, height: 60 },
    tolerance: 6,
  },
};

describe("theme slider challenge", () => {
  it("builds issue, refresh, and verify bodies for the public slider contract", () => {
    const issue = sliderIssueBody("survey-submit", "11111111-1111-4111-8111-111111111111");
    assert.deepEqual(issue, {
      scene: "survey-submit",
      method: "slider",
      operationId: "11111111-1111-4111-8111-111111111111",
    });
    const refresh = sliderRefreshBody(issued.challengeId, "33333333-3333-4333-8333-333333333333");
    assert.deepEqual(refresh, {
      challengeId: issued.challengeId,
      method: "slider",
      operationId: "33333333-3333-4333-8333-333333333333",
    });
    assert.notEqual(refresh.operationId, issue.operationId);
    assert.deepEqual(sliderVerifyBody(refresh.challengeId, { x: 120.5, y: 3 }), {
      challengeId: refresh.challengeId,
      method: "slider",
      responseX: 120.5,
      responseY: 3,
    });
  });

  it("accepts a slider payload and rejects a ticket that is not a slider pass", () => {
    assert.equal(readSliderIssued(issued)?.slider.puzzleUrl, "data:image/svg+xml,piece");
    assert.equal(readSliderIssued({ ...issued, method: "email" }), undefined);
    assert.equal(readSliderIssued({ ...issued, slider: { ...issued.slider, bgUrl: "" } }), undefined);
    assert.equal(readSliderTicket({
      verified: true,
      ticket: "vt-1",
      scene: "comment-create",
      method: "slider",
      expiresAt: issued.expiresAt,
    }), "vt-1");
    assert.equal(readSliderTicket({ verified: true, ticket: "vt-1", method: "email" }), "");
    assert.equal(readSliderTicket({ verified: true, ticket: "", method: "slider" }), "");
  });
});
