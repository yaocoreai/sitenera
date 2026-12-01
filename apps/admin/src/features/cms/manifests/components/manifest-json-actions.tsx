import { t, msg } from "@admin/common/i18n";
import { useState, type ReactNode } from "react";
import { useFormContext, type Path } from "react-hook-form";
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
import { useManifestTemplateVariables } from "../hooks/use-manifest-template-variables";
import {
  manifestBuiltInVariableGroups,
  manifestExamples,
  stringifyManifestJson,
  type ManifestFormValues,
} from "../lib/manifest";

export function ManifestJsonActions({
  disabled,
  siteId,
  fieldName,
}: Readonly<{
  disabled: boolean;
  siteId: string;
  fieldName: Path<ManifestFormValues>;
}>) {
  const { setValue } = useFormContext<ManifestFormValues>();
  const [variablesOpen, setVariablesOpen] = useState(false);
  const variables = useManifestTemplateVariables(siteId, variablesOpen);
  const siteGroup = manifestBuiltInVariableGroups.find((group) => group.label === "Site");
  const otherGroups = manifestBuiltInVariableGroups.filter((group) => group.label !== "Site");
  const siteStatus = variables.isError
    ? msg("Failed to load Site custom fields")
    : variables.isLoading
      ? msg("Loading Site custom fields…")
      : undefined;

  return (
    <>
      <SeoTemplateSyntaxButton
        disabled={disabled}
        siteId={siteId}
        example="{{ site.fields.title | truncate: 24 }}"
        paths={
          <ul className="space-y-1 text-muted-foreground">
            <li>
              <code className="font-mono text-xs text-foreground">{t("site")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("domain")}</code>,{" "}
              <code className="font-mono text-xs text-foreground">{t("route")}</code>{t(", and ")}
              <code className="font-mono text-xs text-foreground">{t("locale")}</code> {t("are built in.")}</li>
            <li>
              {t("Custom fields use")}{" "}
              <code className="font-mono text-xs text-foreground">{t("site.fields.&lt;key&gt;")}</code>.
            </li>
          </ul>
        }
      />
      <ActionMenu label={t("Examples")} icon={<Layers />} disabled={disabled}>
        {manifestExamples.map((example) => (
          <DropdownMenuItem
            key={example.key}
            onSelect={() =>
              setValue(fieldName, stringifyManifestJson(example.manifestJson), {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          >
            {t(example.label)}
          </DropdownMenuItem>
        ))}
      </ActionMenu>
      <ActionMenu label={t("Variables")} icon={<Braces />} disabled={disabled} onOpenChange={setVariablesOpen}>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{t("Site")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
            <DropdownMenuLabel>{t("Site")}</DropdownMenuLabel>
            <VariableItems variables={siteGroup?.variables ?? []} />
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("Site custom fields")}</DropdownMenuLabel>
            <VariableItems variables={variables.siteFields} status={siteStatus} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {otherGroups.map((group) => (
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
    <DropdownMenuItem key={variable} onSelect={() => copyVariable(variable)}>
      <span className="truncate font-mono text-xs">{variable}</span>
    </DropdownMenuItem>
  ));
}

function VariableSubmenu({
  label,
  variables,
  status,
}: Readonly<{
  label: string;
  variables: readonly string[];
  status?: string;
}>) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t(label)}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
        <VariableItems variables={variables} status={status} />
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
