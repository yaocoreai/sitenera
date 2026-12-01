import { themeCatalog } from "./catalog.ts";
import { themeTemplateDirectory } from "./manifest-registry.ts";
import { useLayoutSlots } from "./layout-slots.ts";

export type SlotPreviewItem = Readonly<{ key: string; label: string; available: boolean }>;

export type SlotPreviewRuntime = Readonly<{
  templateKey: string;
  viewport: string;
  viewportWidth: number;
  activeSlot?: string;
  slots: readonly SlotPreviewItem[];
}>;

export function slotPreviewRuntime(templateKey: string, activeSlot?: string, viewport = ""): SlotPreviewRuntime | undefined {
  const directory = themeTemplateDirectory(templateKey, themeCatalog.templates.map((item) => item.key));
  const template = themeCatalog.templates.find((item) => item.key === directory);
  if (!template) return undefined;
  return {
    templateKey: directory,
    viewport,
    viewportWidth: 0,
    ...(activeSlot ? { activeSlot } : {}),
    slots: [...(useLayoutSlots(templateKey) ? themeCatalog.layout.slots : []), ...template.slots].map((slot) => ({
      key: slot.key,
      label: slot.label,
      available: true,
    })),
  };
}
