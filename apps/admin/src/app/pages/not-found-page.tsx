import { FileQuestionMark } from "lucide-react"

import { Link } from "@admin/common/navigation"
import { Button } from "@admin/common/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty"
import { ADMIN_DEFAULT_HOME_PATH } from "@admin/config/auth"
import { t } from "@admin/common/i18n";

export function NotFoundPage() {
  return (
    <div className="flex h-full items-center justify-center">
      <Empty className="w-full max-w-md flex-none gap-6 border-none">
        <EmptyHeader>
          <EmptyMedia variant="error">
            <FileQuestionMark />
          </EmptyMedia>
          <EmptyTitle>{t("Page not found")}</EmptyTitle>
          <EmptyDescription>
            {t("This address does not match an admin page yet.")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild>
            <Link href={ADMIN_DEFAULT_HOME_PATH}>{t("Back to overview")}</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  )
}
