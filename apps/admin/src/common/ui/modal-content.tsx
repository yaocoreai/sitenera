import { useContext, useEffect, useState, type ComponentProps } from "react";
import { Dialog } from "radix-ui";

import { AgentSheetContext } from "@admin/common/agent/components";
import { AgentModalRootContext, AssistantModalContext, useAssistantModalHost } from "@admin/common/agent/modal";
import { PanelAgent } from "@admin/common/agent/panel";
import { cn } from "@admin/common/utils/style";

type ContentProps = ComponentProps<typeof Dialog.Content> & { "data-slot": string; layer?: "preview" };

export function ModalContent({ className, style, children, layer, onEscapeKeyDown, ...props }: ContentProps) {
  const scope = useContext(AgentModalRootContext);
  const assistant = useContext(AssistantModalContext);
  const panelId = scope?.path.at(-1)?.id;
  const requestAgentClose = scope?.requestAgentClose;
  const canAutoClose = assistant?.canAutoClose;
  const closeAfterSave = scope?.open && scope.closeAfterSave;
  useEffect(() => {
    if (!closeAfterSave || !panelId || !requestAgentClose) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled && canAutoClose?.(panelId) !== false) requestAgentClose();
    });
    return () => { cancelled = true; };
  }, [canAutoClose, closeAfterSave, panelId, requestAgentClose]);
  const panel = scope?.requestAgentClose && !props.asChild ? (
    <PanelAgent label={scope.path.at(-1)?.label ?? "Page panel"} onClose={scope.requestAgentClose} />
  ) : null;

  return (
    <AgentSheetContext.Provider value={scope}>
      {scope?.modal && assistant && !props.asChild ? (
        <ModalViewport className={className} style={style} layer={layer} onEscapeKeyDown={onEscapeKeyDown} {...props}>
          {children}
          {panel}
        </ModalViewport>
      ) : (
        <Dialog.Content
          className={className}
          style={style}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
            else onEscapeKeyDown?.(event);
          }}
          {...props}
        >
          {children}
          {panel}
          {panel && assistant && <ModelessPanelHost />}
        </Dialog.Content>
      )}
    </AgentSheetContext.Provider>
  );
}

function ModelessPanelHost() {
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  useAssistantModalHost(element);
  return <span hidden ref={setElement} />;
}

function ModalViewport({
  "data-slot": slot, className, style, children, layer, onEscapeKeyDown, onKeyDown, onInteractOutside, ...props
}: ContentProps) {
  const scope = useContext(AgentSheetContext);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useAssistantModalHost(element);
  return (
    <Dialog.Content
      {...props}
      data-slot="modal-viewport"
      className={cn(
        "pointer-events-none! fixed inset-0 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-300",
        layer === "preview" ? "z-[100]" : "z-50",
      )}
      onEscapeKeyDown={(event) => {
        if (event.isComposing) {
          event.preventDefault();
        } else {
          onEscapeKeyDown?.(event);
        }
      }}
      onInteractOutside={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-slot="assistant-layer"]')) {
          event.preventDefault();
        } else {
          onInteractOutside?.(event);
        }
      }}
    >
      <div
        data-slot={slot}
        data-state={scope?.open ? "open" : "closed"}
        data-modal-interaction=""
        className={cn("pointer-events-auto", className, "z-0")}
        style={style}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
      <div ref={setElement} className="contents" />
    </Dialog.Content>
  );
}
