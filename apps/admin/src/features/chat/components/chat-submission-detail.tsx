import type { ReactNode } from "react";
import { format } from "date-fns";

import type { ChatSubmissionRow } from "@admin/api/modules/chat";
import { useT } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { chatSubmissionChoices } from "../lib/chat";
import { ChatMarkBadge } from "./chat-mark";

type Props = {
  row: ChatSubmissionRow | null;
  title?: string;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function ChatSubmissionDetail({ row, title, onClose, onCloseAutoFocus }: Props) {
  const t = useT();
  const choices = row?.payload.kind === "choice" ? chatSubmissionChoices(row.payload) : [];
  const fields = row?.payload.kind === "form" ? row.payload.fields ?? [] : [];
  return (
    <PageSheet
      open={row !== null}
      onOpenChange={(open) => { if (!open) onClose(); }}
      onCloseAutoFocus={onCloseAutoFocus}
      size="editor"
      title={<span className="block wrap-anywhere">{title || t("Submission")}</span>}
      bodyClassName="min-w-0 px-4 pb-6"
    >
      {row && (
        <div className="flex min-w-0 flex-col gap-5 text-sm">
          <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
            <DetailFact label={t("Received")}>{format(new Date(row.createdAt), "yyyy-MM-dd HH:mm:ss")}</DetailFact>
            <DetailFact label={t("Mark")}><ChatMarkBadge mark={row.mark} /></DetailFact>
            <DetailFact label={t("Kind")}>{row.kind === "choice" ? t("Choice") : t("Form")}</DetailFact>
            <DetailFact label={t("Language")}>{row.locale || "—"}</DetailFact>
            <div className="col-span-2 grid min-w-0 gap-1">
              <dt className="text-muted-foreground">{t("Path")}</dt>
              <dd className="break-all font-mono">{row.pagePath || "—"}</dd>
            </div>
          </dl>
          <section className="grid min-w-0 gap-2">
            <h3 className="font-medium">{t("Answers")}</h3>
            {fields.length > 0 ? (
              <dl className="divide-y overflow-hidden rounded-lg border">
                {fields.map((field, index) => (
                  <div key={index} className="grid min-w-0 gap-1 px-3 py-2.5">
                    <dt className="wrap-anywhere text-xs text-muted-foreground">{field.label}</dt>
                    <dd className="whitespace-pre-wrap wrap-anywhere">{field.value || "—"}</dd>
                  </div>
                ))}
              </dl>
            ) : choices.length > 0 ? (
              <ul className="grid list-disc gap-1 pl-5">
                {choices.map((choice, index) => <li key={index} className="whitespace-pre-wrap wrap-anywhere">{choice}</li>)}
              </ul>
            ) : <p className="text-muted-foreground">—</p>}
          </section>
        </div>
      )}
    </PageSheet>
  );
}

function DetailFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}
