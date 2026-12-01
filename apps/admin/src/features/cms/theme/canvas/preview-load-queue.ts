const canvasPreviewLoadLimit = 4;
const canvasPreviewLoadTimeout = 5_000;

export type EnqueueCanvasPreview = (start: (complete: () => void) => void) => () => void;

export function createCanvasPreviewLoadQueue(limit = canvasPreviewLoadLimit): EnqueueCanvasPreview {
  const waiting = new Set<() => void>();
  let active = 0;

  return (start) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const complete = () => {
      if (waiting.delete(run) || timeout === undefined) return;
      clearTimeout(timeout);
      timeout = undefined;
      active -= 1;
      waiting.values().next().value?.();
    };
    const run = () => {
      waiting.delete(run);
      active += 1;
      timeout = setTimeout(complete, canvasPreviewLoadTimeout);
      start(complete);
    };

    if (active < limit) run();
    else waiting.add(run);
    return complete;
  };
}
