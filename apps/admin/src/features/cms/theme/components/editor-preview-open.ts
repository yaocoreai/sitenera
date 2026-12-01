import { toast } from "sonner";
import { t } from "@admin/common/i18n";
import { createThemePreviewUrl } from "../data/preview-publish";

export function openThemePreview(input: Parameters<typeof createThemePreviewUrl>[0]) {
  const popup = window.open("", "_blank");
  if (!popup) {
    toast.error(t("Unable to open the preview window"));
    return;
  }
  void createThemePreviewUrl(input).then(({ url }) => {
    if (popup.closed) return;
    popup.opener = null;
    popup.location.replace(url);
  }).catch((error: unknown) => {
    if (!popup.closed) popup.close();
    toast.error(error instanceof Error ? t(error.message) : t("Failed to create preview URL"));
  });
}
