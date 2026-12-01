import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import type { DiySection } from "./types";
import { fromFormValues, toFormValues, type SectionDefinition } from "../data/settings";
import { toCmsFormFields, useCmsFormTypeRegistry } from "../../form";
import { useCmsSettingValidation } from "../../form/setting-validation";
import { SidebarHeader } from "./editor-primitives";
import { useSettingBindingFieldAction, type RequestSettingBinding } from './editor-setting-binding';
import { msg } from "@admin/common/i18n";

type SelectedComponentSidebarProps = {
  section: DiySection;
  slotLabel: string;
  definition?: SectionDefinition;
  values: Record<string, unknown>;
  onValuesChange: (values: Record<string, unknown>) => void;
  onClose: () => void;
  bindings: Record<string, string>;
  onBindingsChange: (bindings: Record<string, string>) => void;
  onRequestBinding: RequestSettingBinding;
};

export function SelectedComponentSidebar({
  section,
  slotLabel,
  definition,
  values,
  onValuesChange,
  onClose,
  bindings,
  onBindingsChange,
  onRequestBinding,
}: SelectedComponentSidebarProps) {
  const settings = definition?.settings;
  const cmsFormTypes = useCmsFormTypeRegistry();
  const fields = useMemo(() => toCmsFormFields(settings ?? [], cmsFormTypes), [settings, cmsFormTypes]);
  const defaultValues = useMemo(() => toFormValues(settings ?? [], values), [settings, values]);
  const renderFieldAction = useSettingBindingFieldAction({ fields: settings ?? [], values, bindings, onChange: onBindingsChange, onRequestBinding });
  const settingValidation = useCmsSettingValidation(settings, undefined, (nextValues, _form, info) => onValuesChange(fromFormValues(settings ?? [], nextValues, values, info?.name)));

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close component editor")} description={slotLabel} onClose={onClose} title={section.label} />
      <div className="p-4 pb-8">
        <AppForm
          size="sm"
          key={section.id}
          fields={fields}
          defaultValues={defaultValues}
          layout={{ columns: 1 }}
          renderFieldAction={renderFieldAction}
          {...settingValidation}
        />
      </div>
    </aside>
  );
}
