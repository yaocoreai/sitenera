import { Badge } from "@admin/common/ui/badge";
import { DropdownMenuItem } from "@admin/common/ui/dropdown-menu";
import { surveyMarkLabel, surveyMarks, type SurveyMark } from "../lib/survey";
import { t } from "@admin/common/i18n";


export function SurveyMarkBadge({ mark }: { mark: string }) {
  const variant = mark === "spam" ? "destructive" : mark === "useful" ? "default" : "secondary";
  return <Badge variant={variant}>{t(surveyMarkLabel(mark))}</Badge>;
}

export function surveyMarkMenuItems({ mark, onMark }: { mark: string; onMark: (mark: SurveyMark) => void }) {
  return surveyMarks.map((value) => (
    <DropdownMenuItem key={value} disabled={mark === value} onClick={() => onMark(value)}>
      {t("Mark {mark}", { mark: t(surveyMarkLabel(value)) })}
    </DropdownMenuItem>
  ));
}
