import { useCallback, useRef, useState } from "react";

export type PreviewFrameConfig = Readonly<{ identity: string }>;

export type BufferedPreviewFrame<T extends PreviewFrameConfig> = Readonly<{
  config: T;
  measured: boolean;
  requestId: number;
}>;

export function getStagingPreviewFrame(activeFrame: number) {
  return activeFrame === 0 ? 1 : 0;
}

export function shownPreviewFrame(
  revealed: { readonly url?: string; readonly frame: number },
  frameUrls: readonly [string | undefined, string | undefined],
) {
  if ((revealed.frame !== 0 && revealed.frame !== 1) || !revealed.url) return -1;
  return frameUrls[revealed.frame] === revealed.url ? revealed.frame : -1;
}

/** The hidden frame loads the next preview. The visible frame keeps its current document. */
export function assignPreviewFrameUrl(
  frameUrls: readonly [string | undefined, string | undefined],
  shownFrame: number,
  previewUrl: string | undefined,
) {
  if (!previewUrl) return undefined;
  const staging = getStagingPreviewFrame(shownFrame);
  if (frameUrls[staging] === previewUrl) return undefined;
  const next = [frameUrls[0], frameUrls[1]] as [string | undefined, string | undefined];
  next[staging] = previewUrl;
  return next;
}

export function useBufferedPreviewFrames<T extends PreviewFrameConfig>(
  desired: T | undefined,
  fallbackHeight: number,
  options: Readonly<{ releaseInactiveAfterPromote?: boolean }> = {},
) {
  const iframeRefs = useRef<Array<HTMLIFrameElement | null>>([null, null]);
  const activeFrameRef = useRef(0);
  const [activeFrame, setActiveFrame] = useState(0);
  const [frameHeights, setFrameHeights] = useState([fallbackHeight, fallbackHeight]);
  const [frameState, setFrameState] = useState<Readonly<{
    nextRequestId: number;
    requestedIdentity?: string;
    frames: Array<BufferedPreviewFrame<T> | undefined>;
  }>>(() => ({
    nextRequestId: 1,
    requestedIdentity: desired?.identity,
    frames: [desired ? { config: desired, measured: false, requestId: 0 } : undefined, undefined],
  }));

  if (frameState.requestedIdentity !== desired?.identity) {
    const frames = desired ? [...frameState.frames] : [undefined, undefined];
    if (desired) {
      const targetFrame = frameState.frames[activeFrame]
        ? getStagingPreviewFrame(activeFrame)
        : activeFrame;
      frames[targetFrame] = { config: desired, measured: false, requestId: frameState.nextRequestId };
      setFrameHeights((current) => current[targetFrame] === fallbackHeight
        ? current
        : current.map((value, index) => index === targetFrame ? fallbackHeight : value));
    }
    setFrameState({
      nextRequestId: frameState.nextRequestId + 1,
      requestedIdentity: desired?.identity,
      frames,
    });
  }

  const findFrame = useCallback((source: MessageEventSource | null) => (
    iframeRefs.current.findIndex((iframe) => source === iframe?.contentWindow)
  ), []);

  const isActiveFrame = useCallback((frame: number) => activeFrameRef.current === frame, []);

  const setFrameHeight = useCallback((frame: number, height: number) => {
    setFrameHeights((current) => current[frame] === height
      ? current
      : current.map((value, index) => index === frame ? height : value));
    setFrameState((current) => {
      const candidate = current.frames[frame];
      if (!candidate || candidate.measured) return current;
      return {
        ...current,
        frames: current.frames.map((value, index) => index === frame
          ? { ...candidate, measured: true }
          : value),
      };
    });
  }, []);

  const promoteRenderedFrame = useCallback((frame: number, identity: string) => {
    if (activeFrameRef.current === frame || identity !== frameState.requestedIdentity) return;
    const candidate = frameState.frames[frame];
    if (candidate?.config.identity !== identity) return;
    const previousFrame = activeFrameRef.current;
    activeFrameRef.current = frame;
    setActiveFrame(frame);
    if (options.releaseInactiveAfterPromote) {
      setFrameState((current) => ({
        ...current,
        frames: current.frames.map((value, index) => index === previousFrame ? undefined : value),
      }));
    }
  }, [frameState.frames, frameState.requestedIdentity, options.releaseInactiveAfterPromote]);

  return {
    activeFrame,
    activeHeight: frameHeights[activeFrame],
    findFrame,
    frameHeights,
    frames: frameState.frames,
    iframeRefs,
    isActiveFrame,
    promoteRenderedFrame,
    setFrameHeight,
  } as const;
}
