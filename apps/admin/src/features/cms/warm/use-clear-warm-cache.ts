import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { t, msg } from "@admin/common/i18n";

export function useClearWarmCache(mutationFn: () => Promise<{ cloudflareCleared: boolean }>) {
  return useMutation({
    mutationFn,
    onSuccess: ({ cloudflareCleared }) => {
      toast.success(t(cloudflareCleared ? msg("Origin and Cloudflare caches cleared") : msg("Origin cache cleared")));
    },
    onError: (error) => toast.error(t(error.message)),
  });
}
