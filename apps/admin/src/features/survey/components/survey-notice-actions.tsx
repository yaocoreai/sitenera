import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormContext, type FieldValues, type Path } from "react-hook-form";
import { BookOpen, Braces, Layers } from "lucide-react";
import { toast } from "sonner";

import { surveyApi } from "@admin/api/modules/survey";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { surveysQueryKey } from "../lib/survey";
import { t, msg } from "@admin/common/i18n";


const fieldKeyPattern = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

const noticeExamples: Record<string, readonly { key: string; label: string; value: string }[]> = {
  submitterSubject: [
    { key: "receipt", label: msg("Receipt"), value: "We received {{reference}}" },
    { key: "named", label: msg("Named receipt"), value: "Thanks {{fields.name}} — {{reference}}" },
  ],
  submitterText: [
    {
      key: "reference",
      label: msg("Reference only"),
      value: "Your reference is {{reference}}.",
    },
    {
      key: "answers",
      label: msg("With submitted fields"),
      value: "Hello {{fields.name}},\n\nWe received your message.\nReference: {{reference}}\nEmail: {{fields.email}}\nMessage: {{fields.message}}",
    },
  ],
  submitterHtml: [
    { key: "reference", label: msg("Reference only"), value: "<p>Your reference is {{reference}}.</p>" },
    {
      key: "answers",
      label: msg("With submitted fields"),
      value: "<p>Hello {{fields.name}},</p>\n<p>We received your message.</p>\n<p>Reference: {{reference}}</p>\n<p>Email: {{fields.email}}</p>\n<p>Message: {{fields.message}}</p>",
    },
  ],
  adminSubject: [
    { key: "new", label: msg("New submission"), value: "New submission {{reference}}" },
    { key: "named", label: msg("Named submission"), value: "New submission from {{fields.name}} ({{reference}})" },
  ],
  adminText: [
    { key: "reference", label: msg("Reference only"), value: "A survey was submitted. Reference {{reference}}." },
    {
      key: "answers",
      label: msg("With submitted fields"),
      value: "A survey was submitted.\nReference: {{reference}}\nName: {{fields.name}}\nEmail: {{fields.email}}\nMessage: {{fields.message}}",
    },
  ],
  adminHtml: [
    { key: "reference", label: msg("Reference only"), value: "<p>A survey was submitted. Reference {{reference}}.</p>" },
    {
      key: "answers",
      label: msg("With submitted fields"),
      value: "<p>A survey was submitted.</p>\n<p>Reference: {{reference}}</p>\n<p>Name: {{fields.name}}</p>\n<p>Email: {{fields.email}}</p>\n<p>Message: {{fields.message}}</p>",
    },
  ],
};

type SurveyVariable = { variable: string; label: string };
type SurveyVariableGroup = { id: string; title: string; variables: SurveyVariable[] };

export function SurveyNoticeActions<TValues extends FieldValues>({
  disabled,
  siteId,
  fieldName,
  groups,
}: Readonly<{
  disabled: boolean;
  siteId: string;
  fieldName: Path<TValues>;
  groups?: readonly SurveyVariableGroup[];
}>) {
  const { setValue } = useFormContext<TValues>();
  const fields = useSurveyNoticeFields(siteId, groups === undefined);
  const variableGroups = groups ?? fields.variableGroups;
  const examples = noticeExamples[fieldName] ?? [];
  const status = groups
      ? variableGroups.length === 0
      ? msg("No survey fields")
      : undefined
    : fields.isError
      ? msg("Failed to load survey fields")
      : fields.isLoading
        ? msg("Loading survey fields…")
        : undefined;

  return (
    <>
      <SurveyNoticeSyntaxButton disabled={disabled} variableGroups={variableGroups} status={status} />
      <ActionMenu label={t("Examples")} icon={<Layers />} disabled={disabled || examples.length === 0}>
        {examples.map((example) => (
          <DropdownMenuItem
            key={example.key}
            onSelect={() =>
              setValue(fieldName, example.value as never, {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          >
            {t(example.label)}
          </DropdownMenuItem>
        ))}
      </ActionMenu>
      <ActionMenu label={t("Variables")} icon={<Braces />} disabled={disabled}>
        <DropdownMenuItem onSelect={() => copyVariable("reference")}>
          <span className="truncate font-mono text-xs">{t("reference")}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {variableGroups.length === 0 ? (
          <DropdownMenuItem disabled>{t(status ?? msg("No survey fields"))}</DropdownMenuItem>
        ) : (
          variableGroups.map((group) => (
            <DropdownMenuSub key={group.id}>
              <DropdownMenuSubTrigger>{t(group.title)}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 w-72 overflow-y-auto">
                {group.variables.map((item) => (
                  <DropdownMenuItem key={item.variable} onSelect={() => copyVariable(item.variable)}>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{item.variable}</span>
                    <span className="max-w-24 truncate text-xs text-muted-foreground">{t(item.label)}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))
        )}
      </ActionMenu>
    </>
  );
}

function SurveyNoticeSyntaxButton({
  disabled,
  variableGroups,
  status,
}: Readonly<{
  disabled: boolean;
  variableGroups: readonly SurveyVariableGroup[];
  status?: string;
}>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Syntax")} onClick={() => setOpen(true)}>
            <BookOpen />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("Syntax")}</TooltipContent>
      </Tooltip>
      <PageSheet
        open={open}
        onOpenChange={setOpen}
        side="left"
        size="editor"
        title={t("Email template syntax")}
        description={t("Tokens in the subject, text, and HTML. At least one of them must include the reference.")}
        headerClassName="border-b"
        bodyClassName="space-y-6 overflow-y-auto p-4 text-sm"
      >
        <section className="space-y-2">
          <h3 className="font-medium">{t("Expressions")}</h3>
          <p className="text-muted-foreground">{t("Wrap a token in double braces. Text around a token stays as written.")}</p>
          <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{t("Hello {{fields.name}}, your reference is {{reference}}.")}</pre>
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">{t("Tokens")}</h3>
          <ul className="space-y-2 text-muted-foreground">
            <li>
              <Token>{t("reference")}</Token> {t("is the public submission code.")}</li>
            <li>
              <Token>{t("fields.&lt;key&gt;")}</Token> {t("is the submitted answer for that question key. A choice uses its label. A file uses its file name. A missing answer is left blank.")}</li>
            <li>{t("HTML inserts escape the answer. Line breaks in an answer become line breaks in the HTML body.")}</li>
          </ul>
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">{t("Survey fields")}</h3>
          {variableGroups.length > 0 ? (
            <div className="space-y-3">
              {variableGroups.map((group) => (
                <div key={group.id} className="space-y-1">
                  <h4 className="font-medium">{t(group.title)}</h4>
                  <ul className="space-y-1">
                    {group.variables.map((item) => (
                      <li key={item.variable}>
                        <button type="button" className="font-mono text-xs text-foreground hover:underline" onClick={() => void copyVariable(item.variable)}>
                          {item.variable}
                        </button>
                        <span className="ml-2 text-xs text-muted-foreground">{t(item.label)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground">{t(status ?? msg("This site has no survey fields."))}</p>
          )}
        </section>
      </PageSheet>
    </>
  );
}

function ActionMenu({
  label,
  icon,
  disabled,
  children,
}: Readonly<{
  label: string;
  icon: ReactNode;
  disabled: boolean;
  children: ReactNode;
}>) {
  return (
    <DropdownMenu>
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

function Token({ children }: { children: string }) {
  return <code className="font-mono text-xs text-foreground">{children}</code>;
}

function useSurveyNoticeFields(siteId: string, enabled: boolean) {
  const query = useQuery({
    queryKey: surveysQueryKey(siteId),
    queryFn: () => surveyApi.definition.list({ siteId }),
    enabled: enabled && Boolean(siteId),
  });
  const variableGroups = useMemo(() => readSurveyVariableGroups(query.data), [query.data]);
  return {
    variableGroups,
    isLoading: Boolean(siteId) && query.isPending,
    isError: query.isError && query.data === undefined,
  };
}

function readSurveyVariableGroups(data: unknown): SurveyVariableGroup[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; remark?: unknown; key?: unknown; definition?: { fields?: unknown } };
    const listed = Array.isArray(row.definition?.fields) ? row.definition.fields : [];
    const seen = new Set<string>();
    const variables = listed.flatMap((field) => {
      if (!field || typeof field !== "object") return [];
      const source = field as { key?: unknown; label?: unknown };
      const key = typeof source.key === "string" ? source.key : "";
      if (!fieldKeyPattern.test(key) || seen.has(key)) return [];
      seen.add(key);
      const label = typeof source.label === "string" && source.label.trim() ? source.label.trim() : key;
      return [{ variable: `fields.${key}`, label }];
    });
    if (!row.id || variables.length === 0) return [];
    const title = typeof row.remark === "string" && row.remark.trim()
      ? row.remark.trim()
      : typeof row.key === "string"
        ? row.key
        : "Survey";
    return [{ id: String(row.id), title, variables }];
  });
}

async function copyVariable(variable: string) {
  try {
    await copyTextToClipboard(`{{${variable}}}`);
    toast.success(t("Variable copied"));
  } catch {
    toast.error(t("Failed to copy variable"));
  }
}
