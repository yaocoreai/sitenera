import { forwardRef, useImperativeHandle, useRef } from "react";
import { TranslationControl, type TranslationControlHandle } from "@admin/features/internal/translation/public";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase } from "../data/detail-translation";
import { useEditorSession } from "../store/editor-session";

export type PublishTranslationsHandle = {
  reload: () => void;
};

export const PublishTranslations = forwardRef<PublishTranslationsHandle>(function PublishTranslations(_, ref) {
  const theme = useEditorSession((state) => state.theme);
  const template = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId));
  const page = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId));
  const moduleId = useEditorSession((state) => state.selectedModuleId);
  const themeTranslation = useRef<TranslationControlHandle>(null);
  const templateTranslation = useRef<TranslationControlHandle>(null);
  const pageTranslation = useRef<TranslationControlHandle>(null);
  useImperativeHandle(ref, () => ({
    reload() {
      themeTranslation.current?.reload();
      templateTranslation.current?.reload();
      pageTranslation.current?.reload();
    },
  }), []);
  const translations = [
    theme ? { label: "Theme", key: layoutDetailBase(theme.siteId, theme.id), control: themeTranslation } : undefined,
    theme && template ? { label: "Template", key: templateDetailBase(theme.siteId, theme.id, template.id), control: templateTranslation } : undefined,
    theme && moduleId && page && template?.key !== errorTemplateKey ? { label: "Page", key: pageDetailBase(theme.siteId, moduleId, page.id), control: pageTranslation } : undefined,
  ].flatMap((item) => item ? [item] : []);
  if (!translations.length) return null;
  return (
    <div className="flex flex-col gap-2 [&>button]:w-full [&>button]:justify-start">
      {translations.map((item) => (
        <TranslationControl key={item.key} ref={item.control} label={item.label} translationKey={item.key} />
      ))}
    </div>
  );
});
