export function observeVisibleViewport(element: HTMLElement, onChange?: () => void) {
  const viewport = window.visualViewport;
  if (!viewport) {
    if (!onChange) return;
    onChange();
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }

  const properties = Object.entries({
    "--visible-viewport-top": () => viewport.offsetTop,
    "--visible-viewport-left": () => viewport.offsetLeft,
    "--visible-viewport-right": () => Math.max(0, window.innerWidth - viewport.width - viewport.offsetLeft),
    "--visible-viewport-bottom": () => Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop),
    "--visible-viewport-width": () => viewport.width,
    "--visible-viewport-height": () => viewport.height,
  });
  const update = () => {
    for (const [property, value] of properties) {
      element.style.setProperty(property, `${value()}px`);
    }
    onChange?.();
  };

  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
    for (const [property] of properties) element.style.removeProperty(property);
  };
}
