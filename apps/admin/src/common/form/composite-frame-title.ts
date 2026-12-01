import { createElement, Fragment, type ReactNode } from "react";

import type { CompositeFrameSummary } from "@admin/common/form/composite-host-context";
import { t } from "@admin/common/i18n";

export type CompositeFramePresentation = {
  title: ReactNode;
  literal: boolean;
  breadcrumbLabel: string;
  description: string;
};

export function compositeFramePresentation(
  frame: { title: string; description?: string; summarize?: (draft: unknown) => CompositeFrameSummary },
  draft: unknown,
): CompositeFramePresentation {
  const summary = frame.summarize?.(draft);
  const summaryTitle = summary?.title;
  const title = typeof summaryTitle === "string" ? summaryTitle.trim() || frame.title : summaryTitle || frame.title;
  const literal = typeof title === "string"
    ? Boolean(typeof summaryTitle === "string" && summaryTitle.trim() && summary?.literal)
    : Boolean(summaryTitle && summary?.literal);
  const breadcrumbLabel = summary?.breadcrumbLabel?.trim() || (typeof title === "string" ? title : frame.title);
  const description = summary?.description?.trim() || frame.description?.trim() || "";
  return { title, literal, breadcrumbLabel, description };
}

export function sameCompositeFramePresentation(current: CompositeFramePresentation, next: CompositeFramePresentation) {
  return current.title === next.title
    && current.literal === next.literal
    && current.breadcrumbLabel === next.breadcrumbLabel
    && current.description === next.description;
}

const titleSlot = "\0";

export function compositeFrameHeading(title: ReactNode, literal: boolean, nested: boolean, length: number): ReactNode {
  if (typeof title !== "string") {
    if (!nested) return title;
    const [before, after] = t("Level {length} · {title}", { length, title: titleSlot }).split(titleSlot);
    return createElement(Fragment, null, before ?? "", title, after ?? "");
  }
  const shown = literal ? title : t(title);
  if (nested) return t("Level {length} · {title}", { length, title: shown });
  return literal ? createElement("span", null, shown) : shown;
}

export function compositeFrameCrumb(index: number, label: string, literal: boolean) {
  return t("{index} · {label}", { index: index + 1, label: literal ? label : t(label) });
}
