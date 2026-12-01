import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  CompositeHostContext,
  type CompositeFrameInput,
  type CompositeHostApi,
} from "@admin/common/form/composite-host-context";
import { compositeFramePresentation, sameCompositeFramePresentation } from "@admin/common/form/composite-frame-title";
import {
  CompositeFormSheet,
  type CompositeFrameState,
} from "@admin/common/form/composite-form-sheet";

function createFrame(frame: CompositeFrameInput, id: string): CompositeFrameState {
  return { ...frame, id, draft: frame.value };
}

export function CompositeSheetProvider({ children }: { children: ReactNode }) {
  const idPrefix = useId();
  const nextId = useRef(0);
  const [frames, setFrames] = useState<CompositeFrameState[]>([]);
  const [closingId, setClosingId] = useState<string | null>(null);
  const openedAtRef = useRef(0);
  const framesRef = useRef(frames);
  const closingIdRef = useRef<string | null>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);

  const setFrameStack = (next: CompositeFrameState[]) => {
    framesRef.current = next;
    setFrames(next);
  };

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    if (closingIdRef.current === null) return;
    closingIdRef.current = null;
    setClosingId(null);
  }, []);

  const openRoot = useCallback((frame: CompositeFrameInput) => {
    cancelClose();
    openedAtRef.current = Date.now();
    setFrameStack([createFrame(frame, `${idPrefix}-${nextId.current++}`)]);
  }, [cancelClose, idPrefix]);

  const push = useCallback((frame: CompositeFrameInput) => {
    const current = framesRef.current;
    const retained = current.at(-1)?.id === closingIdRef.current ? current.slice(0, -1) : current;
    cancelClose();
    openedAtRef.current = Date.now();
    setFrameStack([...retained, createFrame(frame, `${idPrefix}-${nextId.current++}`)]);
  }, [cancelClose, idPrefix]);

  const finishCloseTop = useCallback((id: string) => {
    if (closingIdRef.current !== id) return;
    cancelClose();
    const current = framesRef.current;
    const top = current[current.length - 1];
    if (top?.id !== id) return;
    setFrameStack(current.slice(0, -1));
  }, [cancelClose]);

  const beginCloseTop = useCallback((id: string) => {
    const top = framesRef.current[framesRef.current.length - 1];
    if (top?.id !== id || closingIdRef.current === id) return;
    closingIdRef.current = id;
    setClosingId(id);
    if (closeTimerRef.current !== undefined) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => finishCloseTop(id), 500);
  }, [finishCloseTop]);

  useEffect(() => () => {
    if (closeTimerRef.current !== undefined) window.clearTimeout(closeTimerRef.current);
  }, []);

  const jumpTo = useCallback((index: number) => {
    const current = framesRef.current;
    if (index < 0 || index >= current.length - 1) return;
    cancelClose();
    setFrameStack(current.slice(0, index + 1));
  }, [cancelClose]);

  const updateDraft = useCallback((id: string, draft: unknown, changedName?: string) => {
    const current = framesRef.current;
    const index = current.findIndex((frame) => frame.id === id);
    const frame = current[index];
    if (!frame || frame.draft === draft) return;
    const nextFrame = { ...frame, draft };
    const next = current.map((item, frameIndex) => frameIndex === index ? nextFrame : item);
    framesRef.current = next;
    if (!sameCompositeFramePresentation(compositeFramePresentation(frame, frame.draft), compositeFramePresentation(nextFrame, draft))) {
      setFrames(next);
    }
    frame.onLiveChange(draft, changedName);
  }, []);

  const api = useMemo<CompositeHostApi>(
    () => ({
      isOpen: frames.length > 0,
      depth: frames.length,
      openRoot,
      push,
      jumpTo,
    }),
    [frames.length, jumpTo, openRoot, push],
  );

  return (
    <CompositeHostContext.Provider value={api}>
      {children}
      <CompositeFormSheet
        frames={frames}
        closingId={closingId}
        openedAtRef={openedAtRef}
        onCloseTop={beginCloseTop}
        onClosedTop={finishCloseTop}
        onJumpTo={jumpTo}
        onUpdateDraft={updateDraft}
      />
    </CompositeHostContext.Provider>
  );
}
