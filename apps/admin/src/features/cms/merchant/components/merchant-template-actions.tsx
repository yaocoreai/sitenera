import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormContext, useWatch, type Path } from "react-hook-form";
import { Braces, Layers } from "lucide-react";
import { toast } from "sonner";

import { t, msg } from "@admin/common/i18n";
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
import { listAllModuleProperties, siteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { SeoTemplateSyntaxButton } from "@admin/features/cms/seo/components/seo-template-syntax-sheet";
import {
  merchantBuiltinVariableGroups,
  merchantTemplateExamples,
  stringifyMerchantTemplate,
} from "../lib/merchant";

type MerchantTemplateValues = {
  moduleId: string;
  contentText: string;
};

export function MerchantTemplateActions({
  disabled,
  siteId,
  fieldName,
}: Readonly<{
  disabled: boolean;
  siteId: string;
  fieldName: Path<MerchantTemplateValues>;
}>) {
  const { setValue } = useFormContext<MerchantTemplateValues>();
  const [variablesOpen, setVariablesOpen] = useState(false);
  const moduleId = useWatch<MerchantTemplateValues, "moduleId">({ name: "moduleId" });
  const modules = useQuery({
    ...siteModulesQueryOptions(siteId),
    enabled: Boolean(siteId),
  });
  const selectedModule = modules.data?.find((item) => item.id === moduleId);
  const parentModule = selectedModule?.parentKey
    ? modules.data?.find((item) => item.key === selectedModule.parentKey)
    : undefined;
  const properties = useQuery({
    queryKey: ["cms", "merchant-template-variables", siteId, moduleId],
    queryFn: () => listAllModuleProperties(siteId, moduleId),
    enabled: variablesOpen && Boolean(siteId && moduleId),
  });
  const parentProperties = useQuery({
    queryKey: ["cms", "merchant-template-variables", siteId, parentModule?.id],
    queryFn: () => listAllModuleProperties(siteId, parentModule!.id),
    enabled: variablesOpen && Boolean(siteId && parentModule?.id),
  });
  const entryFields = entryFieldPaths(properties.data, "entry");
  const parentFields = entryFieldPaths(parentProperties.data, "parentEntry");
  const entryStatus = fieldStatus(moduleId, properties);
  const parentStatus = !moduleId
    ? msg("Select a page module")
    : modules.isError
      ? msg("Failed to load entry fields")
      : modules.isPending
        ? msg("Loading entry fields…")
        : !parentModule
          ? msg("No variables")
          : fieldStatus(parentModule.id, parentProperties);

  return (
    <>
      <SeoTemplateSyntaxButton
        disabled={disabled}
        example="{{ entry.fields.title | trim | truncate: 150 }}"
        paths={
          <ul className="space-y-1 text-muted-foreground">
            <li>
              <code className="font-mono text-xs text-foreground">entry.id</code>,{" "}
              <code className="font-mono text-xs text-foreground">parentEntry.id</code>,{" "}
              <code className="font-mono text-xs text-foreground">module.key</code>,{" "}
              <code className="font-mono text-xs text-foreground">module.name</code>,{" "}
              <code className="font-mono text-xs text-foreground">site.defaultCurrency</code>
              {" "}
              {t("and")}
              {" "}
              <code className="font-mono text-xs text-foreground">route.canonical</code>
              {" "}
              {t("are built in.")}
            </li>
            <li>
              {t("Entry fields use")}{" "}
              <code className="font-mono text-xs text-foreground">entry.fields.&lt;key&gt;</code>.{" "}
              {t("Parent entry fields use")}{" "}
              <code className="font-mono text-xs text-foreground">parentEntry.fields.&lt;key&gt;</code>.
            </li>
            <li>{t("price is a number with at most 2 decimal places. The feed adds the site currency. availability must be in_stock, out_of_stock, preorder, or backorder.")}</li>
            <li>{t("image_url resolves an image to an absolute URL on this request's origin. price_amount formats that number to 2 decimal places. price_currency reads the site default currency.")}</li>
          </ul>
        }
      />
      <ActionMenu label="Examples" icon={<Layers />} disabled={disabled}>
        {merchantTemplateExamples.map((example) => (
          <DropdownMenuItem
            key={example.key}
            onSelect={() =>
              setValue(fieldName, stringifyMerchantTemplate(example.content), {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          >
            {t(example.label)}
          </DropdownMenuItem>
        ))}
      </ActionMenu>
      <ActionMenu label="Variables" icon={<Braces />} disabled={disabled} onOpenChange={setVariablesOpen}>
        <FieldSubmenu
          label="Entry"
          builtin={builtinVariables("Entry")}
          customLabel="Entry fields"
          custom={entryFields}
          customStatus={entryStatus}
        />
        <FieldSubmenu
          label="Parent entry"
          builtin={builtinVariables("Parent entry")}
          customLabel="Parent entry fields"
          custom={parentFields}
          customStatus={parentStatus}
        />
        {merchantBuiltinVariableGroups
          .filter((group) => group.label !== "Entry" && group.label !== "Parent entry")
          .map((group) => (
            <VariableSubmenu key={group.label} label={group.label} variables={group.variables} />
          ))}
      </ActionMenu>
    </>
  );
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

function builtinVariables(label: string) {
  return merchantBuiltinVariableGroups.find((group) => group.label === label)?.variables ?? [];
}

function entryFieldPaths(
  definitions: readonly { status: string; targetType: string; key: string }[] | undefined,
  scope: "entry" | "parentEntry",
) {
  return [...new Set(
    (definitions ?? [])
      .filter((definition) => definition.status === "active" && definition.targetType === "siteModuleEntry")
      .map((definition) => `${scope}.fields.${definition.key}`),
  )].sort();
}

function fieldStatus(
  moduleId: string,
  query: { isError: boolean; isPending: boolean },
) {
  if (!moduleId) return msg("Select a page module");
  if (query.isError) return msg("Failed to load entry fields");
  if (query.isPending) return msg("Loading entry fields…");
  return undefined;
}

function FieldSubmenu({
  label,
  builtin,
  customLabel,
  custom,
  customStatus,
}: Readonly<{
  label: string;
  builtin: readonly string[];
  customLabel: string;
  custom: readonly string[];
  customStatus?: string;
}>) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t(label)}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-72 overflow-y-auto">
        <DropdownMenuLabel>{t(label)}</DropdownMenuLabel>
        <VariableItems variables={builtin} />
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
      <DropdownMenuSubContent className="max-h-72 w-72 overflow-y-auto">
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
