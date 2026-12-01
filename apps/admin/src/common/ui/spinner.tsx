import { Loader2Icon } from "lucide-react"

import { cn } from "@admin/common/utils/style"
import { t } from "@admin/common/i18n";


function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      role="status"
      aria-label={t("Loading")}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
