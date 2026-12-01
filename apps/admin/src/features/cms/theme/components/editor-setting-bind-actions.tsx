import { siteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { type ReactNode, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Braces, Layers } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { SeoTemplateSyntaxButton } from "@admin/features/cms/seo/components/seo-template-syntax-sheet";
import { useManifestTemplateVariables } from "@admin/features/cms/manifests/hooks/use-manifest-template-variables";
import { loadSettingBindingSources } from "../data/setting-bindings";
import { useEditorSession } from "../store/editor-session";
import { t, msg } from "@admin/common/i18n";

const settingBindExamples = [
  { key: "site-title", label: msg("Site title"), expression: "{{ site.fields.title | default: setting.value }}" },
  { key: "site-title-trim", label: msg("Trimmed site title"), expression: "{{ site.fields.title | trim | default: setting.value }}" },
  { key: "entry-title", label: msg("Entry title"), expression: "{{ entry.fields.title | default: setting.value }}" },
] as const;

// Page payload from adaptPage. Manifest also lists domain.canonicalPolicy, which this payload does not have.
const pagePayloadGroups = [
  { label: "Domain", variables: ["domain.id", "domain.host", "domain.defaultLocale"] },
  { label: "Route and locale", variables: ["route.baseUrl", "route.path", "route.canonical", "route.url", "route.query", "locale.code", "locale.og", "locale.prefixed"] },
  { label: "Setting", variables: ["setting.value"] },
  { label: "Page", variables: ["page.id", "page.routePath", "page.templateKey", "page.instanceKey"] },
] as const;

const parentVariables = ["parentModule.id", "parentModule.key", "parentModule.name", "parentModule.routePrefix", "parentEntry.id"] as const;

const siteVariables = ["site.id", "site.defaultLocale", "site.supportedLocales", "site.defaultCurrency", "site.publishedThemeId"] as const;
const moduleVariables = ["module.id", "module.key", "module.name", "module.routePrefix"] as const;
const entryVariables = ["entry.id"] as const;

export function FieldExpressionEditorActions({ siteId, moduleKeys, onInsert }: {
  siteId?: string;
  moduleKeys: readonly string[];
  onInsert: (expression: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const modules = useQuery({ ...siteModulesQueryOptions(siteId ?? ""), enabled: open && Boolean(siteId) });
  const status = modules.isError ? msg("Failed to load custom fields")
    : modules.isLoading ? "Loading custom fields…" : undefined;
  const multiple = moduleKeys.length > 1;
  const example = multiple ? `{{ ${moduleKeys[0]}.entry.fields.title | default: setting.value }}` : "{{ entry.fields.title | default: setting.value }}";
  const insert = (path: string) => onInsert(`{{ ${path} }}`);
  return (
    <div className="flex items-center gap-1">
      <SeoTemplateSyntaxButton
        disabled={false}
        siteId={siteId}
        example={example}
        paths={<p>{multiple
          ? t("Use the module key before module or entry. Only the module and entry supplied by the component are available. setting.value is the fallback.")
          : t("module and entry are supplied by the component. setting.value is the fallback supplied by the component.")}</p>}
      />
      <ActionMenu label={t("Variables")} icon={<Braces />} onOpenChange={setOpen}>
        {moduleKeys.map((key) => {
          const module = modules.data?.find((item) => item.key === key);
          return <FieldExpressionModuleMenu key={key} label={module?.name || key} moduleId={module?.id} namespace={multiple ? key : undefined} siteId={siteId} status={status} onSelect={insert} />;
        })}
        <DropdownMenuSeparator />
        <VariableItems variables={["setting.value"]} onSelect={insert} />
      </ActionMenu>
    </div>
  );
}

function FieldExpressionModuleMenu({ label, siteId, moduleId, namespace, status, onSelect }: {
  label: string;
  siteId?: string;
  moduleId?: string;
  namespace?: string;
  status?: string;
  onSelect: (variable: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const sources = useQuery({
    queryKey: ["cms", "theme", "field-expression-sources", siteId, moduleId],
    queryFn: () => loadSettingBindingSources(siteId ?? "", moduleId, { publicModuleOnly: true }),
    enabled: open && Boolean(siteId && moduleId),
  });
  const fieldStatus = status ?? (sources.isError ? msg("Failed to load custom fields")
    : sources.isLoading ? "Loading custom fields…"
    : !moduleId ? "Module is unavailable" : undefined);
  const qualify = (path: string) => namespace ? `${namespace}.${path}` : path;
  return (
    <DropdownMenuSub onOpenChange={setOpen}>
      <DropdownMenuSubTrigger><span>{label}</span></DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuLabel>{t("Module")}</DropdownMenuLabel>
        <VariableItems variables={[...moduleVariables, ...fieldPaths(sources.data, "module.fields")].map(qualify)} onSelect={onSelect} />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("Entry")}</DropdownMenuLabel>
        <VariableItems variables={[...entryVariables, ...fieldPaths(sources.data, "entry.fields")].map(qualify)} onSelect={onSelect} />
        {fieldStatus ? <DropdownMenuItem disabled>{t(fieldStatus)}</DropdownMenuItem> : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function SettingBindEditorActions({
  siteId,
  onInsert,
}: {
  siteId?: string;
  onInsert: (expression: string) => void;
}) {
  const moduleId = useEditorSession((state) => state.selectedModuleId ?? undefined);
  const [variablesOpen, setVariablesOpen] = useState(false);
  const variables = useManifestTemplateVariables(siteId ?? "", variablesOpen);
  const moduleSources = useQuery({
    queryKey: ["cms", "setting-bind-field-variables", siteId, moduleId],
    queryFn: () => loadSettingBindingSources(siteId ?? "", moduleId),
    enabled: variablesOpen && Boolean(siteId && moduleId),
  });
  const modules = useQuery({
    ...siteModulesQueryOptions(siteId ?? ""),
    enabled: Boolean(siteId),
  });
  const parentModuleId = parentOf(modules.data, moduleId);
  const parentSources = useQuery({
    queryKey: ["cms", "setting-bind-field-variables", siteId, parentModuleId, "parent"],
    queryFn: () => loadSettingBindingSources(siteId ?? "", parentModuleId),
    enabled: variablesOpen && Boolean(siteId && parentModuleId),
  });
  const moduleFields = fieldPaths(moduleSources.data, "module.fields");
  const entryFields = fieldPaths(moduleSources.data, "entry.fields");
  const parentModuleFields = renamedPaths(parentSources.data, "module.fields", "parentModule.fields");
  const parentEntryFields = renamedPaths(parentSources.data, "entry.fields", "parentEntry.fields");
  const siteStatus = !siteId
    ? msg("Site is unavailable")
    : variables.isError
      ? msg("Failed to load Site custom fields")
      : variables.isLoading
        ? msg("Loading Site custom fields…")
        : undefined;
  const moduleStatus = fieldStatus(Boolean(siteId && moduleId), moduleSources.isPending, moduleSources.isError && moduleSources.data === undefined, msg("Module custom fields"));
  const entryStatus = fieldStatus(Boolean(siteId && moduleId), moduleSources.isPending, moduleSources.isError && moduleSources.data === undefined, msg("Entry custom fields"));
  const parentModuleStatus = parentFieldStatus({
    siteReady: Boolean(siteId && moduleId),
    modulesPending: Boolean(siteId) && modules.isPending,
    modulesError: modules.isError && modules.data === undefined,
    parentModuleId,
    sourcesPending: parentSources.isPending,
    sourcesError: parentSources.isError && parentSources.data === undefined,
    label: "Parent module fields",
  });
  const parentEntryStatus = parentFieldStatus({
    siteReady: Boolean(siteId && moduleId),
    modulesPending: Boolean(siteId) && modules.isPending,
    modulesError: modules.isError && modules.data === undefined,
    parentModuleId,
    sourcesPending: parentSources.isPending,
    sourcesError: parentSources.isError && parentSources.data === undefined,
    label: "Parent entry fields",
  });

  return (
    <div className="flex items-center gap-1">
      <SeoTemplateSyntaxButton
        disabled={false}
        siteId={siteId}
        example="{{ site.fields.title | default: setting.value }}"
        paths={
          <ul className="space-y-1 text-muted-foreground">
            <li>
              <code className="font-mono text-xs text-foreground">setting.value</code> {t("is this field&apos;s stored value.")}</li>
            <li>
              <code className="font-mono text-xs text-foreground">{t("site")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("domain")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("route")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("locale")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("module")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("entry")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("page")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("parentModule")}</code>{t(", and ")}
              <code className="font-mono text-xs text-foreground">{t("parentEntry")}</code> {t("are on the page payload.")}</li>
            <li>
              {t("Custom fields use")}{" "}
              <code className="font-mono text-xs text-foreground">{t("site.fields.&lt;key&gt;")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("module.fields.&lt;key&gt;")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("entry.fields.&lt;key&gt;")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("parentModule.fields.&lt;key&gt;")}</code>{t(", and ")}
              <code className="font-mono text-xs text-foreground">{t("parentEntry.fields.&lt;key&gt;")}</code>.
            </li>
          </ul>
        }
      />
      <ActionMenu label={t("Examples")} icon={<Layers />}>
        {settingBindExamples.map((example) => (
          <DropdownMenuItem key={example.key} onSelect={() => onInsert(example.expression)}>
            {t(example.label)}
          </DropdownMenuItem>
        ))}
      </ActionMenu>
      <ActionMenu label={t("Variables")} icon={<Braces />} onOpenChange={setVariablesOpen}>
        <FieldGroup label={t("Site")} variables={siteVariables} customLabel="Site custom fields" customVariables={variables.siteFields} customStatus={siteStatus} />
        <VariableSubmenu label={t("Domain")} variables={pagePayloadGroups[0].variables} />
        <VariableSubmenu label={t("Route and locale")} variables={pagePayloadGroups[1].variables} />
        <VariableSubmenu label={t("Setting")} variables={pagePayloadGroups[2].variables} />
        <FieldGroup label={t("Module")} variables={moduleVariables} customLabel={msg("Module custom fields")} customVariables={moduleFields} customStatus={moduleStatus} />
        <FieldGroup label={t("Entry")} variables={entryVariables} customLabel={msg("Entry custom fields")} customVariables={entryFields} customStatus={entryStatus} />
        <VariableSubmenu label={t("Page")} variables={pagePayloadGroups[3].variables} />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{t("Parent")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
            <DropdownMenuLabel>{t("Parent")}</DropdownMenuLabel>
            <VariableItems variables={parentVariables} />
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("Parent module fields")}</DropdownMenuLabel>
            <VariableItems variables={parentModuleFields} status={parentModuleStatus} />
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("Parent entry fields")}</DropdownMenuLabel>
            <VariableItems variables={parentEntryFields} status={parentEntryStatus} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </ActionMenu>
    </div>
  );
}

function ActionMenu({
  label,
  icon,
  children,
  onOpenChange,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon-xs" aria-label={t(label)}>
              {icon}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{t(label)}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FieldGroup({
  label,
  variables,
  customLabel,
  customVariables,
  customStatus,
  onSelect,
}: {
  label: string;
  variables: readonly string[];
  customLabel: string;
  customVariables: readonly string[];
  customStatus?: string;
  onSelect?: (variable: string) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuLabel>{t(label)}</DropdownMenuLabel>
        <VariableItems variables={variables} onSelect={onSelect} />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t(customLabel)}</DropdownMenuLabel>
        <VariableItems variables={customVariables} status={customStatus} onSelect={onSelect} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function fieldPaths(sources: readonly { path: string }[] | undefined, prefix: string) {
  return (sources ?? []).map((item) => item.path).filter((path) => path.startsWith(`${prefix}.`)).sort();
}

function renamedPaths(sources: readonly { path: string }[] | undefined, from: string, to: string) {
  return fieldPaths(sources, from).map((path) => `${to}${path.slice(from.length)}`);
}

function parentOf(modules: readonly { id: string; key: string; parentKey: string | null }[] | undefined, moduleId: string | undefined) {
  if (!modules || !moduleId) return undefined;
  const parentKey = modules.find((item) => item.id === moduleId)?.parentKey;
  if (!parentKey) return undefined;
  return modules.find((item) => item.key === parentKey)?.id;
}

function parentFieldStatus(input: {
  siteReady: boolean;
  modulesPending: boolean;
  modulesError: boolean;
  parentModuleId: string | undefined;
  sourcesPending: boolean;
  sourcesError: boolean;
  label: string;
}) {
  if (!input.siteReady) return t("Module is unavailable");
  if (input.modulesError) return t("Failed to load {label}", { label: t(input.label) });
  if (input.modulesPending) return t("Loading {label}…", { label: t(input.label) });
  if (!input.parentModuleId) return t("No parent module");
  if (input.sourcesError) return t("Failed to load {label}", { label: t(input.label) });
  if (input.sourcesPending) return t("Loading {label}…", { label: t(input.label) });
  return undefined;
}

function fieldStatus(enabled: boolean, pending: boolean, error: boolean, label: string) {
  if (!enabled) return t("Module is unavailable");
  if (error) return t("Failed to load {label}", { label: t(label) });
  if (pending) return t("Loading {label}…", { label: t(label) });
  return undefined;
}

function VariableSubmenu({
  label,
  variables,
}: {
  label: string;
  variables: readonly string[];
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <VariableItems variables={variables} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function VariableItems({
  variables,
  status,
  onSelect = copyVariable,
}: {
  variables: readonly string[];
  status?: string;
  onSelect?: (variable: string) => void;
}) {
  if (variables.length === 0) {
    return <DropdownMenuItem disabled>{t(status ?? msg("No variables"))}</DropdownMenuItem>;
  }
  return variables.map((variable) => (
    <DropdownMenuItem key={variable} onSelect={() => onSelect(variable)}>
      <span className="truncate font-mono text-xs">{variable}</span>
    </DropdownMenuItem>
  ));
}

async function copyVariable(variable: string) {
  try {
    await copyTextToClipboard(`{{${variable}}}`);
    toast.success(t("Variable copied"));
  } catch {
    toast.error(t("Failed to copy variable"));
  }
}
