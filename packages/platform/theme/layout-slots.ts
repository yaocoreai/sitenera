import { themeManifest } from "./manifest-registry.ts";
import { themeTemplateSetting } from "./template-settings.ts";
import { templateRendersLayoutSlots } from "./manifest.ts";
import type { ErrorPayload, PagePayload } from "./payload.ts";

type DocumentPayload = PagePayload | ErrorPayload;

export function useLayoutSlots(source: DocumentPayload | string) {
  const templateKey = typeof source === "string"
    ? source
    : source.kind === "page" ? source.page.templateKey : source.page?.templateKey ?? "";
  const directoryLayout = themeTemplateSetting(templateKey)?.layout !== false;
  return templateRendersLayoutSlots(templateKey, themeManifest().templates, directoryLayout);
}
