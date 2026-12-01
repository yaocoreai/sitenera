import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type { PublicChallengeScene, ThemeChallengeResult } from "./api.ts";
import stylesheet from "./slider-challenge.css?inline";
import { SliderChallenge } from "./slider.tsx";

function ChallengePopover({
  onDismiss,
  scene,
  operationId,
  onVerified,
}: Readonly<{
  onDismiss(): void;
  scene: PublicChallengeScene;
  operationId: string;
  onVerified(ticket: string): void;
}>) {
  const panel = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(320);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useLayoutEffect(() => {
    const node = panel.current;
    const frame = node?.parentElement?.parentElement;
    if (!node || !frame) return;
    const topLayer = typeof node.showPopover === "function";
    if (topLayer) node.showPopover();
    const place = () => {
      const anchor = frame.getBoundingClientRect();
      const panelRect = node.getBoundingClientRect();
      const margin = 16;
      const gap = 8;
      const roomBelow = window.innerHeight - anchor.bottom - gap - margin;
      const roomAbove = anchor.top - gap - margin;
      const above = panelRect.height > roomBelow && roomAbove > roomBelow;
      const top = above ? anchor.top - gap - panelRect.height : anchor.bottom + gap;
      const viewportTop = Math.max(margin, Math.min(top, window.innerHeight - panelRect.height - margin));
      const viewportRight = window.innerWidth - margin;
      const left = anchor.left + panelRect.width <= viewportRight ? anchor.left : anchor.right - panelRect.width;
      node.style.top = `${viewportTop - (topLayer ? 0 : anchor.top)}px`;
      node.style.left = `${Math.max(margin, left) - (topLayer ? 0 : anchor.left)}px`;
    };
    place();
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setAvailableWidth(entry.contentRect.width);
      place();
    });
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
      if (topLayer) node.hidePopover();
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, []);
  return (
    <div ref={panel} className="cms-slider-challenge-popover" popover="manual" role="dialog" aria-label="Verification">
      <SliderChallenge scene={scene} operationId={operationId} availableWidth={availableWidth} onVerified={onVerified} />
    </div>
  );
}

export function mountSliderChallenge(
  host: HTMLElement,
  input: Readonly<{ scene: PublicChallengeScene; operationId: string; anchor?: HTMLElement }>,
  signal: AbortSignal,
): Promise<ThemeChallengeResult> {
  if (signal.aborted) return Promise.resolve({ ticket: "", outcome: "cancelled" });
  const anchor = input.anchor?.isConnected ? input.anchor : host;
  const parent = anchor.parentElement;
  if (!host.isConnected || !anchor.isConnected || !parent) {
    return Promise.resolve({ ticket: "", outcome: "unavailable" });
  }
  if (!document.head.querySelector("style[data-cms-slider-challenge]")) {
    const style = document.createElement("style");
    style.dataset.cmsSliderChallenge = "";
    style.textContent = stylesheet;
    document.head.append(style);
  }
  const frame = document.createElement("span");
  frame.className = "cms-slider-challenge-frame";
  const slot = document.createElement("div");
  parent.insertBefore(frame, anchor);
  frame.append(anchor, slot);
  try {
    const root = createRoot(slot);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: ThemeChallengeResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", cancel);
        queueMicrotask(() => {
          root.unmount();
          frame.replaceWith(anchor);
          resolve(result);
        });
      };
      const cancel = () => finish({ ticket: "", outcome: "cancelled" });
      signal.addEventListener("abort", cancel, { once: true });
      root.render(
        <ChallengePopover
          scene={input.scene}
          operationId={input.operationId}
          onDismiss={cancel}
          onVerified={(ticket) => finish({ ticket, outcome: "ticket" })}
        />,
      );
    });
  } catch {
    frame.replaceWith(anchor);
    return Promise.resolve({ ticket: "", outcome: "unavailable" });
  }
}
