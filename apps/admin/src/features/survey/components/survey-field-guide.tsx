import { useState } from "react";
import { BookOpen } from "lucide-react";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { surveyQuestionFact, surveyQuestionTypes, type SurveyQuestionFact } from "../types/survey-question.ts";
import { fieldTypesForKind, surveyFieldTypeLabels, surveyFieldTypes, type SurveyBuilderValues } from "../lib/survey";
import { t, msg } from "@admin/common/i18n";

const typeNotes: Record<(typeof surveyFieldTypes)[number], string> = {
  text: msg("One line. Min length can be 0. Max length starts at 1. Both stop at 10000, and min length cannot be above max length. A non-empty answer shorter than the minimum or longer than the maximum is rejected. On the page, an answer longer than 10000 characters is rejected. Stored text is at most 10000 characters."),
  textarea: msg("Several lines. Rows run from 2 to 12 and start at 3. Length limits match a one-line text field."),
  email: msg("Must include @ and a dotted domain, with no spaces. When the submitter notice is on and the first email question has an answer, the receipt goes to that answer. Length limits match a one-line text field."),
  phone: msg("A telephone field. Length limits match a one-line text field."),
  password: msg("The answer is masked. Length limits match a one-line text field."),
  number: msg("A number. Min and max are optional, and min cannot be above max. A number below a set minimum or above a set maximum is rejected."),
  date: msg("A calendar date, stored as YYYY-MM-DD."),
  datetime: msg("A date and time. It must start with YYYY-MM-DDTHH:mm."),
  blank: msg("Write the sentence in Text and mark each blank as ${name}. The name is the placeholder. The sentence is saved up to 2000 characters. The answer joins the blanks with line breaks. With no sentence, the title is used. Length limits match a one-line text field."),
  hidden: msg("Not shown on the page. The placeholder is submitted as the answer and is saved up to 200 characters. Length limits match a one-line text field."),
  select: msg("One option from a menu. The placeholder is the empty first row and is saved up to 200 characters."),
  radio: msg("The visitor picks one option."),
  checkbox: msg("Each option is a checkbox. On a collection, one option is a single checkbox. A required question needs at least one selected option."),
  switch: msg("One checkbox. With no options saved, the value is on."),
  image_choice: msg("The visitor picks one option. An image address is saved up to 500 characters."),
  file: msg("The visitor uploads files. Accept limits this question, such as image/* or .pdf, and is saved up to 200 characters. Max files is 1 to 10. Max file size is in bytes, up to 25 × 1024 × 1024. The site max file size also applies, and so does a site list of extensions."),
  nps: msg("A row of scores. Leave min and max empty for 0 to 10. Min cannot be above max, and the two ends can be at most 20 apart. Min label and max label sit under the ends. An empty label shows that end's value. Each label is saved up to 80 characters."),
  slider: msg("A slider. Leave min and max empty for 0 to 100. Min cannot be above max, and the two ends can be at most 1000 apart. Min label and max label sit under the ends. An empty label shows that end's value. Each label is saved up to 80 characters."),
  rank: msg("The visitor reorders the options. A required question must include each option once."),
  heading: msg("A heading. It is not an answer and cannot be required."),
  description: msg("The title is the paragraph. It is not an answer and cannot be required."),
  divider: msg("A horizontal line. The title and description are only for this list, and it cannot be required."),
};

const guideGroupTitles = {
  written: msg("Written answers"),
  choice: msg("Choices"),
  scale: msg("Scales"),
  file: "Files",
  layout: msg("Layout"),
} as const satisfies Record<SurveyQuestionFact["guide"], string>;

const typeGroups = (Object.keys(guideGroupTitles) as SurveyQuestionFact["guide"][]).map((guide) => ({
  title: guideGroupTitles[guide],
  types: surveyQuestionTypes.filter((type) => surveyQuestionFact(type)?.guide === guide),
}));

export function SurveyFieldGuideButton({
  disabled,
  kind,
}: {
  disabled: boolean;
  kind: SurveyBuilderValues["kind"];
}) {
  const [open, setOpen] = useState(false);
  const allowed = new Set<string>(fieldTypesForKind(kind));
  const groups = typeGroups.flatMap((group) => {
    const types = group.types.filter((type) => allowed.has(type));
    return types.length > 0 ? [{ title: group.title, types }] : [];
  });
  return (
    <>
      <LabelIconTooltip label={t("Guide")}>
        <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Guide")} onClick={() => setOpen(true)}>
          <BookOpen />
        </Button>
      </LabelIconTooltip>
      <PageSheet
        open={open}
        onOpenChange={setOpen}
        side="left"
        size="editor"
        title={t("Field guide")}
        description={kind === "survey"
          ? t("This list numbers each question. The published page lists every question, each on a full row.")
          : t("A collection lists every shown question on one page. From 834px wide, width is 1/1, 1/2, or 1/3. Narrower pages stack those questions.")}
        headerClassName="border-b"
        bodyClassName="space-y-6 overflow-y-auto p-4 text-sm"
      >
        <section className="space-y-2">
          <h3 className="font-medium">{t("Questions")}</h3>
          <p className="text-muted-foreground">{t("A form keeps 1 to 40 questions. Each question needs a title. A title longer than 200 characters is rejected. Description is optional text under the title, saved up to 500 characters. Examples inserts a filled question, and Add inserts the next question. Keys are assigned automatically, and adding the same example again keeps the key unique.")}</p>
          <p className="text-muted-foreground">{t("Choice questions list options in the question editor. Each option has a label, saved up to 200 characters, and a question can have up to 40. A value is saved as a lowercase code of up to 64 characters. Letters, digits, underscores, and hyphens are kept, other characters become underscores, and underscores at either end are removed. The code must start with a letter or digit. Otherwise it is saved from its position: option_1 for the first option, option_2 for the second, and so on. Two options that become the same code are rejected. Dropdown, single choice, multiple choice, image choice, and ranking save one option labeled Option when the list is empty.")}</p>
        </section>
        {groups.map((group) => (
          <section key={group.title} className="space-y-3">
            <h3 className="font-medium">{t(group.title)}</h3>
            <ul className="space-y-3">
              {group.types.map((type) => (
                <li key={type}>
                  <p className="font-medium">{t(surveyFieldTypeLabels[type])}</p>
                  <p className="text-muted-foreground">{t(typeNotes[type])}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </PageSheet>
    </>
  );
}
