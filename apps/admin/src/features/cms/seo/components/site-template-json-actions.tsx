import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormContext, type FieldValues, type Path, type PathValue } from "react-hook-form";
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
import { useSeoTemplateVariables } from "../hooks/use-seo-template-variables";
import { stringifySeoContent } from "../lib/seo-template";
import { SeoTemplateSyntaxButton } from "./seo-template-syntax-sheet";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";

export type SiteTemplateValues = {
  contentText: string;
  robotsTxt: string;
};

export function SeoRecipeJsonActions<TValues extends FieldValues>({
  disabled,
  siteId,
  moduleId = "",
  fieldName,
}: Readonly<{
  disabled: boolean;
  siteId: string;
  moduleId?: string;
  fieldName: Path<TValues>;
}>) {
  const { setValue } = useFormContext<TValues>();
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [variablesOpen, setVariablesOpen] = useState(false);
  const profiles = useQuery({
    queryKey: ["cms", "seo", "profiles"],
    queryFn: () => cmsApi.seo.profile.list(),
    enabled: examplesOpen || variablesOpen,
  });
  const variables = useSeoTemplateVariables({
    open: variablesOpen,
    siteId,
    moduleId,
    baseVariables: profiles.data?.variables ?? [],
  });
  const siteGroup = variables.builtinGroups.find((group) => group.label === "Site");
  const otherGroups = variables.builtinGroups.filter((group) => group.label !== "Site");
  const siteStatus = variables.isSiteError
    ? msg("Failed to load Site custom fields")
    : variables.isSiteLoading
      ? msg("Loading Site custom fields…")
      : undefined;
  const moduleStatus = variables.isModuleError
    ? msg("Failed to load custom fields")
    : variables.isModuleLoading
      ? "Loading custom fields…"
      : undefined;
  const exampleStatus = profiles.isError
    ? msg("Failed to load examples")
    : profiles.isPending
      ? msg("Loading examples…")
      : undefined;
  const builtinStatus = variablesOpen && profiles.isPending
    ? msg("Loading examples…")
    : variablesOpen && profiles.isError
      ? msg("Failed to load examples")
      : undefined;

  return (
    <>
      <SeoTemplateSyntaxButton disabled={disabled} siteId={siteId} />
      <ActionMenu label={t("Examples")} icon={<Layers />} disabled={disabled} onOpenChange={setExamplesOpen}>
        {profiles.data?.profiles.length ? profiles.data.profiles.map((example) => (
          <DropdownMenuItem
            key={example.key}
            onSelect={() =>
              setValue(fieldName, stringifySeoContent(example.starter) as PathValue<TValues, Path<TValues>>, {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          >
            {t(example.label)}
          </DropdownMenuItem>
        )) : (
          <DropdownMenuItem disabled>{t(exampleStatus ?? msg("No examples"))}</DropdownMenuItem>
        )}
      </ActionMenu>
      <ActionMenu label={t("Variables")} icon={<Braces />} disabled={disabled} onOpenChange={setVariablesOpen}>
        <ContextSubmenu
          label={t("Site")}
          builtin={siteGroup?.variables ?? []}
          builtinStatus={builtinStatus}
          customLabel={t("Site custom fields")}
          custom={variables.site}
          customStatus={siteStatus}
        />
        {otherGroups.map((group) =>
          moduleId && (group.label === "Module" || group.label === "Entry") ? (
            <ContextSubmenu
              key={group.label}
              label={group.label}
              builtin={group.variables}
              builtinStatus={builtinStatus}
              customLabel={t("{group} custom fields", { group: t(group.label) })}
              custom={group.label === "Module" ? variables.module : variables.entry}
              customStatus={moduleStatus}
            />
          ) : (
            <VariableSubmenu key={group.label} label={group.label} variables={group.variables} />
          ),
        )}
      </ActionMenu>
    </>
  );
}

export function SiteTemplateJsonActions(
  props: Readonly<{
    disabled: boolean;
    siteId: string;
    fieldName: Path<SiteTemplateValues>;
  }>,
) {
  return <SeoRecipeJsonActions<SiteTemplateValues> {...props} />;
}

function ActionMenu({
  label,
  icon,
  disabled,
  onOpenChange,
  children,
}: Readonly<{
  label: string;
  icon: ReactNode;
  disabled: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}>) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t(label)}>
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

function ContextSubmenu({
  label,
  builtin,
  builtinStatus,
  customLabel,
  custom,
  customStatus,
}: Readonly<{
  label: string;
  builtin: readonly string[];
  builtinStatus?: string;
  customLabel: string;
  custom: readonly string[];
  customStatus?: string;
}>) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t(label)}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuLabel>{t(label)}</DropdownMenuLabel>
        <VariableItems variables={builtin} status={builtinStatus} />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t(customLabel)}</DropdownMenuLabel>
        <VariableItems variables={custom} status={customStatus} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function VariableItems({
  variables,
  status,
}: Readonly<{
  variables: readonly string[];
  status?: string;
}>) {
  if (variables.length === 0) {
    return <DropdownMenuItem disabled>{t(status ?? msg("No variables"))}</DropdownMenuItem>;
  }
  return variables.map((variable) => (
    <DropdownMenuItem key={variable} onSelect={() => void copyVariable(variable)}>
      <span className="truncate font-mono text-xs">{variable}</span>
    </DropdownMenuItem>
  ));
}

function VariableSubmenu({
  label,
  variables,
}: Readonly<{
  label: string;
  variables: readonly string[];
}>) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t(label)}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <VariableItems variables={variables} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

async function copyVariable(variable: string) {
  try {
    await copyTextToClipboard(`{{${variable}}}`);
    toast.success(t("Variable copied"));
  } catch {
    toast.error(t("Failed to copy variable"));
  }
}
