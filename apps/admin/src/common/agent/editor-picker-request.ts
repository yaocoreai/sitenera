import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PickerGuard } from "./picker";

type EditorPickerRequest = { current?: PickerGuard; resolve: (value: null) => void };
export type CaptureEditorPicker = (current?: PickerGuard) => PickerGuard;

export function useEditorPickerRequest<Request extends EditorPickerRequest>(
  identity: string,
  capture: CaptureEditorPicker,
) {
  const owner = useMemo(() => Symbol(), [identity]);
  const [display, setDisplay] = useState<{ owner: symbol; request: Request }>();
  const active = useRef<{ owner: symbol; request?: Request; capture: CaptureEditorPicker }>(undefined);

  useLayoutEffect(() => {
    active.current = { owner, capture };
    return () => {
      const request = active.current?.request;
      active.current = undefined;
      request?.resolve(null);
    };
  }, [owner]);

  useLayoutEffect(() => {
    if (active.current) active.current.capture = capture;
  }, [capture]);

  const open = useCallback((request: Request) => {
    const session = active.current;
    const current = session?.capture(request.current);
    if (!session || !current?.()) {
      request.resolve(null);
      return;
    }
    session.request?.resolve(null);
    let settled = false;
    const wrapped = {
      ...request,
      current: () => active.current === session && session.request === wrapped && current(),
      resolve: (value: Parameters<Request["resolve"]>[0]) => {
        if (settled) return;
        settled = true;
        const applies = wrapped.current();
        if (active.current === session && session.request === wrapped) {
          session.request = undefined;
          setDisplay(undefined);
        }
        request.resolve(applies ? value : null);
      },
    };
    session.request = wrapped;
    setDisplay({ owner: session.owner, request: wrapped });
  }, []);

  return [display?.owner === owner ? display.request : undefined, open] as const;
}
