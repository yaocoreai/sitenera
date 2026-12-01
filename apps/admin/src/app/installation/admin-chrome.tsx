import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "@admin/app/styles/console.css";
import { ConfirmProvider } from "@admin/common/ui/confirm-provider";
import { Toaster } from "@admin/common/ui/sonner";
import { TooltipProvider } from "@admin/common/ui/tooltip";
import { StorageFileSelectProvider } from "@admin/features/internal/storage/public";

export function AdminChrome({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ConfirmProvider>
          <StorageFileSelectProvider>
            {children}
            <Toaster richColors position="top-right" />
          </StorageFileSelectProvider>
        </ConfirmProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
