import { AppForm } from "@admin/common/form/form";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useTabsAgent } from "@admin/common/agent/tabs";
import type { FieldValues } from "react-hook-form";
import type { FormFieldSchema } from "@admin/common/form/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { toCmsFormFields, useCmsFormTypeRegistry } from "../../form";
import { useCmsSettingValidation } from "../../form/setting-validation";
import {
  layoutFormFields,
  layoutFormValues,
  layoutMessageFields,
  layoutMessageValues,
  type LayoutDocument,
} from "../data/layout-document";
import type { SettingField } from "../data/settings";
import { SidebarEmptyState } from "./editor-primitives";
import { nextDraftBaseline, type DraftBaseline } from "../data/draft-baseline";
import { t } from "@admin/common/i18n";
import { themeSettingFormControls } from "./editor-field-control";

const documentTabs = ["settings", "messages"] as const;

export function EditorDocumentForms({
  definition,
  document,
  formKey,
  isCurrent,
  isDraftReady,
  onMessagesChange,
  onSettingsChange,
  renderFieldAction,
  settingsFooter,
}: {
  definition: { settings: SettingField[]; messages: readonly SettingField[] };
  document: LayoutDocument;
  formKey: string;
  isCurrent: () => boolean;
  isDraftReady?: () => boolean;
  onMessagesChange: (values: Record<string, unknown>, changedName?: string) => void;
  onSettingsChange: (values: Record<string, unknown>, changedName?: string) => void;
  renderFieldAction?: (fieldSchema: FormFieldSchema<FieldValues>) => ReactNode;
  settingsFooter?: ReactNode;
}) {
  const [tab, setTab] = useState<string>("settings");
  const [revision] = useState(() => crypto.randomUUID());
  useTabsAgent({ value: tab, tabs: documentTabs, onChange: setTab });
  const cmsFormTypes = useCmsFormTypeRegistry();
  const settingsFields = useMemo(() => layoutFormFields(definition), [definition]);
  const settingsFormFields = useMemo(() => toCmsFormFields(settingsFields, cmsFormTypes), [settingsFields, cmsFormTypes]);
  const settingsValues = useMemo(() => layoutFormValues(definition, document), [definition, document]);
  const messageFields = useMemo(() => layoutMessageFields(definition.messages), [definition]);
  const messageFormFields = useMemo(() => toCmsFormFields(messageFields, cmsFormTypes), [messageFields, cmsFormTypes]);
  const messageValues = useMemo(() => layoutMessageValues(definition.messages, document), [definition, document]);
  const settingsBaseline = useRef<DraftBaseline | null>(null);
  const messagesBaseline = useRef<DraftBaseline | null>(null);
  const beforePatch = () => isCurrent() && (isDraftReady?.() ?? true) ? undefined : "draft_changed";
  const settingsValidation = useCmsSettingValidation(settingsFields, undefined, (_values, form, info) => {
    if (isCurrent()) publishDraftChange(settingsBaseline, form.getValues(), onSettingsChange, info?.name);
  });
  const messagesValidation = useCmsSettingValidation(messageFields, undefined, (_values, form, info) => {
    if (isCurrent()) publishDraftChange(messagesBaseline, form.getValues(), onMessagesChange, info?.name);
  });
  const settingsForm = settingsFields.length === 0 ? (
    <SidebarEmptyState description={t("This item does not define any settings.")} title={t("No settings")} />
  ) : (
    <AppForm
      agent={{ label: "Theme settings", enabled: tab === "settings", revision: `${revision}:settings`, validate: true, beforePatch }}
      defaultValues={settingsValues}
      fields={settingsFormFields}
      controls={themeSettingFormControls}
      key={formKey}
      layout={{ columns: 1 }}
      renderFieldAction={renderFieldAction}
      size="sm"
      {...settingsValidation}
    />
  );
  const messagesForm = messageFields.length === 0 ? (
    <SidebarEmptyState description={t("This item does not define any messages.")} title={t("No messages")} />
  ) : (
    <AppForm
      agent={{ label: "Theme messages", enabled: tab === "messages", revision: `${revision}:messages`, validate: true, beforePatch }}
      defaultValues={messageValues}
      fields={messageFormFields}
      key={`${formKey}:messages`}
      layout={{ columns: 1 }}
      size="sm"
      {...messagesValidation}
    />
  );

  return (
    <Tabs className="p-4 pb-8" value={tab} onValueChange={setTab}>
      <TabsList className="mb-4 grid w-full min-h-8! grid-cols-2">
        <TabsTrigger className="w-full" value="settings">{t("Settings")}</TabsTrigger>
        <TabsTrigger className="w-full" value="messages">{t("Messages")}</TabsTrigger>
      </TabsList>
      { }
      <TabsContent className="data-[state=inactive]:hidden" forceMount value="settings">
        {settingsForm}
        {settingsFooter}
      </TabsContent>
      <TabsContent className="data-[state=inactive]:hidden" forceMount value="messages">{messagesForm}</TabsContent>
    </Tabs>
  );
}

function publishDraftChange(
  baseline: { current: DraftBaseline | null },
  values: Record<string, unknown>,
  onChange: (values: Record<string, unknown>, changedName?: string) => void,
  changedName?: string,
) {
  const next = nextDraftBaseline(baseline.current, values, changedName);
  baseline.current = next.baseline;
  if (next.changed) onChange(values, changedName);
}
