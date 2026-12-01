import { useLayoutEffect, useRef, useState } from "react";
import type { VerifyParam } from "rc-slider-captcha";

import { verificationApi } from "@admin/api/modules/verification";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  SliderChallenge,
  type SliderChallengeProps,
} from "@admin/common/ui/slider-challenge";

const scene = "comment-create";
const tipText = Object.freeze({
  default: "Slide to complete the puzzle",
  loading: "Loading verification…",
  verifying: "Verifying…",
  success: "Verified",
  error: "Verification failed. Try again.",
  errors: "Too many failures. Click to retry.",
  loadFailed: "Verification could not be prepared. Click to retry.",
}) satisfies NonNullable<SliderChallengeProps["tipText"]>;

export function SliderChallengeDemo() {
  const [open, setOpen] = useState(false);
  const [ticket, setTicket] = useState("");
  const [reserved, setReserved] = useState(0);

  return (
    <div className="flex w-full flex-col items-start">
      <div className="relative inline-block max-w-full">
        <Button type="button" variant="outline" onClick={() => setOpen((current) => !current)}>
          Verify
        </Button>
        {open ? (
          <ChallengePopover
            onDismiss={() => setOpen(false)}
            onReserved={setReserved}
            onVerified={(next) => {
              setTicket(next);
              setOpen(false);
            }}
          />
        ) : null}
      </div>
      <div aria-hidden="true" style={{ height: open ? reserved : 0 }} />
      {ticket ? (
        <div className="mt-4 flex w-full min-w-0 items-start gap-2">
          <Badge>Verified</Badge>
          <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">{ticket}</span>
        </div>
      ) : null}
    </div>
  );
}

function ChallengePopover({
  onDismiss,
  onReserved,
  onVerified,
}: Readonly<{
  onDismiss(): void;
  onReserved(height: number): void;
  onVerified(ticket: string): void;
}>) {
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  const reserve = useRef(onReserved);
  dismiss.current = onDismiss;
  reserve.current = onReserved;

  useLayoutEffect(() => {
    const node = panel.current;
    const frame = node?.parentElement;
    if (!node || !frame) return;
    const place = () => {
      const anchor = frame.getBoundingClientRect();
      const panelRect = node.getBoundingClientRect();
      const margin = 16;
      const gap = 8;
      const roomBelow = window.innerHeight - anchor.bottom - gap - margin;
      const roomAbove = anchor.top - gap - margin;
      const above = panelRect.height > roomBelow && roomAbove > roomBelow;
      if (above) {
        node.style.top = "auto";
        node.style.bottom = `calc(100% + ${gap}px)`;
        reserve.current(0);
      } else {
        node.style.bottom = "auto";
        node.style.top = `calc(100% + ${gap}px)`;
        reserve.current(Math.ceil(panelRect.height + gap));
      }
      const viewportRight = window.innerWidth - margin;
      if (anchor.left + panelRect.width <= viewportRight) {
        node.style.right = "auto";
        node.style.left = "0px";
      } else if (anchor.right - panelRect.width >= margin) {
        node.style.left = "auto";
        node.style.right = "0px";
      } else {
        node.style.right = "auto";
        node.style.left = `${margin - anchor.left}px`;
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && frame.contains(event.target)) return;
      dismiss.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss.current();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      reserve.current(0);
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, []);

  return (
    <div
      ref={panel}
      className="absolute z-50 box-content w-[320px] max-w-[320px] rounded-lg border bg-background p-[min(1.25rem,max(0px,calc((100vw-2rem-322px)/2)))] text-inherit shadow-[0_12px_32px_rgb(0_0_0/0.16)]"
      role="dialog"
      aria-label="Verification"
    >
      <IssuedSlider onVerified={onVerified} />
    </div>
  );
}

function IssuedSlider({ onVerified }: Readonly<{ onVerified(ticket: string): void }>) {
  const challengeId = useRef("");
  const [bgSize, setBgSize] = useState({ width: 320, height: 160 });
  const [puzzleWidth, setPuzzleWidth] = useState(60);

  async function request() {
    const issued = challengeId.current
      ? await verificationApi.refresh({
          challengeId: challengeId.current,
          method: "slider",
          operationId: crypto.randomUUID(),
        })
      : await verificationApi.issue({
          scene,
          method: "slider",
          operationId: crypto.randomUUID(),
        });
    if (issued.method !== "slider") throw new Error("Could not start the check.");
    challengeId.current = issued.challengeId;
    setBgSize({ width: issued.slider.bgSize.width, height: issued.slider.bgSize.height });
    setPuzzleWidth(issued.slider.puzzleSize.width);
    return { bgUrl: issued.slider.bgUrl, puzzleUrl: issued.slider.puzzleUrl };
  }

  async function verify(data: VerifyParam) {
    const current = challengeId.current;
    if (!current) throw new Error("Verification challenge is not ready.");
    const ticket = await verificationApi.verify({
      challengeId: current,
      method: "slider",
      responseX: data.x,
      responseY: data.y,
    });
    challengeId.current = "";
    onVerified(ticket.ticket);
  }

  return (
    <SliderChallenge
      mode="embed"
      bgSize={bgSize}
      puzzleSize={{ width: puzzleWidth, left: 0 }}
      request={request}
      onVerify={verify}
      tipText={tipText}
      limitErrorCount={5}
    />
  );
}
