import type { ReactNode } from "react";
import { AccessPageGuard } from "@admin/common/access";
import { t } from "@admin/common/i18n";
import { PageHeader } from "@admin/common/shell/page-header";

export function PaymentPageShell({ title, description, children, headerActions }: { title: string; description: string; children: ReactNode; headerActions?: ReactNode }) {
  return <AccessPageGuard nodeKey="internal-payment"><div className="flex w-full min-w-0 flex-col gap-5">
    <PageHeader title={t(title)} description={t(description)}>{headerActions}</PageHeader>
    {children}
  </div></AccessPageGuard>;
}
