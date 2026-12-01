import { CircleAlert, Inbox } from "lucide-react";
import { t, msg } from "@admin/common/i18n";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@admin/common/ui/empty";

export function PaymentEmpty({ description, error = false }: { description: string; error?: boolean }) {
  return <Empty className="mx-auto max-w-md">
    <EmptyMedia variant={error ? "error" : "icon"}>{error ? <CircleAlert className="size-5" /> : <Inbox className="size-5" />}</EmptyMedia>
    <EmptyHeader><EmptyTitle>{t(error ? msg("Failed to load") : "No data")}</EmptyTitle><EmptyDescription>{t(description)}</EmptyDescription></EmptyHeader>
  </Empty>;
}
