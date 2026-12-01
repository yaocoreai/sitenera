"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as SheetPrimitive } from "radix-ui"

import { AgentModalRootContext, useAgentModal, type PanelCloseOptions } from "@admin/common/agent/modal"
import { formFooterActionClass, useFormSizeClass } from "@admin/common/form/form-size"
import { useUiNode } from "@admin/common/i18n"
import { ModalContent } from "@admin/common/ui/modal-content"
import { cn } from "@admin/common/utils/style"
import { t } from "@admin/common/i18n";

function Sheet({
  children,
  open,
  defaultOpen = false,
  onOpenChange,
  agentLabel,
  agentClose,
  modal = true,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Root> & { agentLabel?: string; agentClose?: PanelCloseOptions }) {
  const agent = useAgentModal(open, defaultOpen, onOpenChange, agentLabel, modal, agentClose)
  return (
    <SheetPrimitive.Root
      data-slot="sheet"
      {...props}
      open={open}
      defaultOpen={defaultOpen}
      modal={modal}
      onOpenChange={agent.onOpenChange}
    >
      <AgentModalRootContext.Provider value={agent.scope}>{children}</AgentModalRootContext.Provider>
    </SheetPrimitive.Root>
  )
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 data-[state=closed]:pointer-events-none! data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  showOverlay = true,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  showOverlay?: boolean
}) {
  const formSizeClass = useFormSizeClass()
  return (
    <SheetPortal>
      { }
      <SheetOverlay
        className={cn(!showOverlay && "bg-transparent")}
        style={showOverlay ? undefined : { pointerEvents: "none" }}
      />
      <ModalContent
        data-slot="sheet-content"
        className={cn(
          "fixed z-50 flex flex-col gap-1 bg-background shadow-lg transition ease-in-out data-[state=closed]:animate-out data-[state=closed]:duration-300 data-[state=open]:animate-in data-[state=open]:duration-500",
          formSizeClass,
          side === "right" &&
            "inset-y-0 right-0 h-full w-full border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm",
          side === "left" &&
            "inset-y-0 left-0 h-full w-full border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm",
          side === "top" &&
            "inset-x-0 top-0 h-auto border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top",
          side === "bottom" &&
            "inset-x-0 bottom-0 h-auto border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-secondary">
            <XIcon className="size-4" />
            <span className="sr-only">{t("Close")}</span>
          </SheetPrimitive.Close>
        )}
      </ModalContent>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", formFooterActionClass, className)}
      {...props}
    />
  )
}

function SheetTitle({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  const title = useUiNode(children);
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("font-semibold text-foreground", className)}
      {...props}
    >
      {title}
    </SheetPrimitive.Title>
  )
}

function SheetDescription({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  const description = useUiNode(children);
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    >
      {description}
    </SheetPrimitive.Description>
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
