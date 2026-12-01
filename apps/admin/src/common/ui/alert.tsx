import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { translateNode } from "@admin/common/i18n"
import { cn } from "@admin/common/utils/style"

const alertVariants = cva(
  "relative grid w-full grid-cols-[auto_1fr] rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground gap-x-3",
  {
    variants: {
      variant: {
        default: "",
        destructive: "",
        success: "",
        warning: "",
        info: "",
      },
      layout: {
        default: "",
        center: "items-center",
      },
    },
    defaultVariants: {
      variant: "default",
      layout: "default",
    },
  }
)

function Alert({
  className,
  variant,
  layout,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(
        alertVariants({ variant, layout }),
        "[&>svg]:col-start-1 [&>svg]:row-start-1 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-primary",
        // Align the icon with the first line when using the default layout.
        layout !== 'center' && "[&>svg]:self-center",
        className
      )}
      {...props}
    />
  )
}

function AlertTitle({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 row-start-1 font-medium tracking-tight self-center",
        className
      )}
      {...props}
    >
      {translateNode(children)}
    </div>
  )
}

function AlertDescription({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-2 text-sm text-muted-foreground [&_p]:leading-relaxed",
        className
      )}
      {...props}
    >
      {translateNode(children)}
    </div>
  )
}

export { Alert, AlertTitle, AlertDescription }
