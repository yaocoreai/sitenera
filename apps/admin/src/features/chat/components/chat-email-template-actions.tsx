import { useState } from "react";
import { BookOpen, Braces, Layers } from "lucide-react";
import { toast } from "sonner";

import { msg, t } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@admin/common/ui/dropdown-menu";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";

export const chatEmailTemplateExamples = {
  subject: "New chat form submission {{reference}}",
  text: "Reference: {{reference}}\n\n{{fields}}",
  html: "<p>Reference: {{reference}}</p>\n<p>{{fields}}</p>",
};

type TemplateField = keyof typeof chatEmailTemplateExamples;

export function ChatEmailTemplateActions({ field, disabled, onExample }: {
  field: TemplateField;
  disabled: boolean;
  onExample: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const tokens = [
    "{{reference}}",
    ...(field === "subject" ? [] : ["{{fields}}"]),
    ...Array.from({ length: 12 }, (_, index) => `{{fields.${index + 1}}}`),
  ];

  async function copy(token: string) {
    try {
      await copyTextToClipboard(token);
      toast.success(t("Variable copied"));
    } catch {
      toast.error(t("Failed to copy variable"));
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Syntax")} title={t("Syntax")} onClick={() => setOpen(true)}>
        <BookOpen />
      </Button>
      <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Examples")} title={t("Examples")} onClick={() => onExample(chatEmailTemplateExamples[field])}>
        <Layers />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Variables")} title={t("Variables")}>
            <Braces />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
          {tokens.map((token) => <DropdownMenuItem key={token} onSelect={() => void copy(token)} className="font-mono text-xs">{token}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <PageSheet
        open={open}
        onOpenChange={setOpen}
        side="left"
        size="editor"
        title={t("Email template syntax")}
        description={t("Wrap a token in double braces. Text around a token stays as written.")}
        headerClassName="border-b"
        bodyClassName="space-y-4 overflow-y-auto p-4 text-sm"
      >
        <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{chatEmailTemplateExamples[field]}</pre>
        <ul className="space-y-2 text-muted-foreground">
          <li><code>{"{{reference}}"}</code> {t(" inserts the saved submission ID.")}</li>
          <li><code>{"{{fields}}"}</code> {t(" inserts all submitted field labels and answers. Include it in the plain-text body and in a custom HTML body when supplied.")}</li>
          <li><code>{"{{fields.1}}"}</code> {t(" inserts the first answer. Use positions 1 through 12 in form order. A missing position is left blank.")}</li>
          <li>{t(msg("Use variables in HTML text. Submitted content is escaped, and line breaks in answers become HTML line breaks."))}</li>
        </ul>
      </PageSheet>
    </>
  );
}
