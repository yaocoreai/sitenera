import { SidebarInset, SidebarProvider } from "@admin/common/ui/sidebar";
import { AdminHeader } from "./admin-header";
import { AdminSidebar } from "./admin-sidebar";
import type { AdminShellProps } from "./shell";

export function AdminShell({ model, children }: AdminShellProps) {
  return (
    <SidebarProvider className="has-data-[variant=inset]:bg-muted/40">
      <AdminSidebar model={model} />
      <SidebarInset className="flex min-w-0 flex-1 flex-col overflow-hidden shadow-none md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-0">
        <AdminHeader model={model.header} />
        <main className="w-full flex-1 overflow-auto bg-background p-3 sm:p-4 md:p-6">
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
