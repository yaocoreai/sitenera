import { createElement, lazy, Suspense, type ComponentType } from "react";

import type { FormControlComponent, FormControlComponentProps } from "@admin/common/form/types";

export function lazyFormControl(
  load: () => Promise<ComponentType<FormControlComponentProps>>,
): FormControlComponent {
  const Control = lazy(async () => ({ default: await load() }));
  return function LazyFormControl(props) {
    return createElement(Suspense, { fallback: null }, createElement(Control, props));
  };
}
