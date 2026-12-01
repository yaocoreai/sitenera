import { createContext, useContext, type ReactNode } from "react";

import type { AppFormControlSize } from "@admin/common/form/types";
import { cn } from "@admin/common/utils/style";

const FormSizeContext = createContext<AppFormControlSize>("default");

export function FormSizeProvider({
  size,
  children,
}: {
  size: AppFormControlSize;
  children: ReactNode;
}) {
  return <FormSizeContext.Provider value={size}>{children}</FormSizeContext.Provider>;
}

export function useFormSize() {
  return useContext(FormSizeContext);
}

/** Class for portaled dialogs, sheets, and popovers opened from a small form. */
export function useFormSizeClass() {
  return useFormSize() === "sm" ? formSizeSmClass : undefined;
}

/**
 * Compact field chrome for `size="sm"`.
 * Descendant selectors outrank each control's own height utilities.
 * Select triggers use `!` because `data-[size=default]:h-9` ties a plain `h-8`.
 */
export const formSizeSmClass = cn(
  "[&_[data-slot=form-label]]:text-sm",
  "[&_[data-slot=label]]:text-sm",
  "[&_[data-slot=form-item]]:gap-1.5",
  "[&_[data-slot=form-field-header]]:gap-0.5",
  "[&_[data-slot=form-field-body]]:gap-1.5",
  "[&_[data-slot=input]]:h-8 [&_[data-slot=input]]:text-sm",
  "[&_[data-slot=textarea]]:min-h-14 [&_[data-slot=textarea]]:text-sm",
  "[&_[data-slot=input-group]:not(:has(textarea))]:h-8",
  "[&_input[data-slot=input-group-control]]:h-8",
  "[&_[data-slot=select-trigger]]:h-8!",
  "[&_[data-slot=button][data-size=default]:not([class*='h-auto']):not([class*='h-1']):not([class*='h-2']):not([class*='h-full'])]:h-8",
  "[&_[data-slot=button][data-size=default][class*='h-auto']]:min-h-8",
);

/**
 * Footer actions stay at the standard button height.
 * `formSizeSmClass` compresses other default buttons to `h-8`.
 */
export const formFooterActionClass =
  "[&_[data-slot=button][data-size=default]:not([class*='h-auto']):not([class*='h-full'])]:h-9!";
