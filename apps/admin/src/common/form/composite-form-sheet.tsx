import { Book } from "lucide-react";
import { Fragment, useEffect, useRef } from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@admin/common/ui/breadcrumb";
import { formSizeSmClass, useFormSize } from "@admin/common/form/form-size";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { cn } from "@admin/common/utils/style";
import { compositeFrameCrumb, compositeFrameHeading, compositeFramePresentation } from "@admin/common/form/composite-frame-title";
import type { CompositeFrameInput } from "@admin/common/form/composite-host-context";
import { msg } from "@admin/common/i18n";

export type CompositeFrameState = CompositeFrameInput & {
  id: string;
  draft: unknown;
};

type OutsideEvent = {
  preventDefault: () => void;
  target: EventTarget | null;
  type?: string;
};

const compositeAgentLabel = "Nested form editor";

export function CompositeFormSheet({
  frames,
  closingId,
  openedAtRef,
  onCloseTop,
  onClosedTop,
  onJumpTo,
  onUpdateDraft,
}: {
  frames: readonly CompositeFrameState[];
  closingId: string | null;
  openedAtRef: { current: number };
  onCloseTop: (id: string) => void;
  onClosedTop: (id: string) => void;
  onJumpTo: (index: number) => void;
  onUpdateDraft: (id: string, draft: unknown, changedName?: string) => void;
}) {
  const menuGuardUntil = useRef(0);
  useEffect(() => {
    const mark = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest('[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]')) return;
      menuGuardUntil.current = Date.now() + 400;
    };
    document.addEventListener("pointerdown", mark, true);
    document.addEventListener("keydown", mark, true);
    return () => {
      document.removeEventListener("pointerdown", mark, true);
      document.removeEventListener("keydown", mark, true);
    };
  }, []);

  const suppressOutsideDismiss = (event: OutsideEvent) => {
    const target = event.target;
    if (Date.now() - openedAtRef.current < 200) {
      event.preventDefault();
      return;
    }
    const focusLeft = event.type === "dismissableLayer.focusOutside";
    const landedOnDocument = target === document.body || target === document.documentElement || !(target instanceof Element);
    if (focusLeft && landedOnDocument && Date.now() < menuGuardUntil.current) {
      event.preventDefault();
      return;
    }
    if (!(target instanceof Element)) return;
    const portaled = target.closest(
      [
        '[data-slot="dropdown-menu-content"]',
        '[data-slot="dropdown-menu-sub-content"]',
        '[data-slot="dialog-content"]',
        '[data-slot="dialog-overlay"]',
        '[data-slot="select-content"]',
        '[data-slot="popover-content"]',
        '[data-slot="sheet-content"]',
      ].join(","),
    );
    if (portaled) event.preventDefault();
  };

  const rootFrame = frames[0];
  if (!rootFrame) return null;
  return (
    <CompositeFrameSheet
      key={rootFrame.id}
      frames={frames}
      index={0}
      closingId={closingId}
      onCloseTop={onCloseTop}
      onClosedTop={onClosedTop}
      onJumpTo={onJumpTo}
      onUpdateDraft={onUpdateDraft}
      onPointerDownOutside={suppressOutsideDismiss}
      onFocusOutside={suppressOutsideDismiss}
      onInteractOutside={suppressOutsideDismiss}
    />
  );
}

function CompositeFrameSheet({
  frames,
  index,
  closingId,
  onCloseTop,
  onClosedTop,
  onJumpTo,
  onUpdateDraft,
  onPointerDownOutside,
  onFocusOutside,
  onInteractOutside,
}: {
  frames: readonly CompositeFrameState[];
  index: number;
  closingId: string | null;
  onCloseTop: (id: string) => void;
  onClosedTop: (id: string) => void;
  onJumpTo: (index: number) => void;
  onUpdateDraft: (id: string, draft: unknown, changedName?: string) => void;
  onPointerDownOutside: (event: OutsideEvent) => void;
  onFocusOutside: (event: OutsideEvent) => void;
  onInteractOutside: (event: OutsideEvent) => void;
}) {
  const formSize = useFormSize();
  const frame = frames[index];
  if (!frame) return null;
  const nextFrame = frames[index + 1];
  const presented = compositeFramePresentation(frame, frame.draft);
  const nested = index > 0;
  const chain = frames.slice(0, index + 1);
  return (
    <PageSheet
      open={frame.id !== closingId}
      agentLabel={compositeAgentLabel}
      agentClose={{ preserveDraft: true }}
      onOpenChange={(next) => {
        if (!next) onCloseTop(frame.id);
      }}
      showOverlay={!nextFrame}
      data-composite-sheet=""
      title={compositeFrameHeading(presented.title, presented.literal, nested, index + 1)}
      description={presented.description || (nested ? msg("Edit nested form values.") : undefined)}
      headerExtra={
        nested ? (
          <Breadcrumb className="mt-2 w-full min-w-0 overflow-x-auto rounded-md border border-border px-2 py-1">
            <BreadcrumbList className="w-max flex-nowrap whitespace-nowrap">
              {chain.map((item, crumbIndex) => {
                const crumbPresented = compositeFramePresentation(item, item.draft);
                const isCurrent = crumbIndex === index;
                const crumb = (
                  <span className="inline-flex items-center gap-1.5">
                    <Book aria-hidden="true" className="size-4 shrink-0" />
                    {compositeFrameCrumb(crumbIndex, crumbPresented.breadcrumbLabel, crumbPresented.literal)}
                  </span>
                );
                return (
                  <Fragment key={item.id}>
                    {crumbIndex > 0 ? <BreadcrumbSeparator /> : null}
                    <BreadcrumbItem>
                      {isCurrent ? (
                        <BreadcrumbPage>{crumb}</BreadcrumbPage>
                      ) : (
                        <BreadcrumbLink
                          href="#"
                          onClick={(event) => {
                            event.preventDefault();
                            onJumpTo(crumbIndex);
                          }}
                        >
                          {crumb}
                        </BreadcrumbLink>
                      )}
                    </BreadcrumbItem>
                  </Fragment>
                );
              })}
            </BreadcrumbList>
          </Breadcrumb>
        ) : null
      }
      headerClassName="pr-4 text-left [&>[data-slot=sheet-title]]:pr-4 [&>[data-slot=sheet-description]]:pr-4"
      bodyClassName={cn("overflow-y-auto px-4 pb-6", formSize === "sm" && formSizeSmClass)}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onClosedTop(frame.id);
      }}
      onPointerDownOutside={onPointerDownOutside}
      onFocusOutside={onFocusOutside}
      onInteractOutside={onInteractOutside}
    >
      {frame.render({
        value: frame.draft,
        disabled: frame.disabled,
        onChange: (value, changedName) => onUpdateDraft(frame.id, value, changedName),
      })}
      {nextFrame ? (
        <CompositeFrameSheet
          key={nextFrame.id}
          frames={frames}
          index={index + 1}
          closingId={closingId}
          onCloseTop={onCloseTop}
          onClosedTop={onClosedTop}
          onJumpTo={onJumpTo}
          onUpdateDraft={onUpdateDraft}
          onPointerDownOutside={onPointerDownOutside}
          onFocusOutside={onFocusOutside}
          onInteractOutside={onInteractOutside}
        />
      ) : null}
    </PageSheet>
  );
}
