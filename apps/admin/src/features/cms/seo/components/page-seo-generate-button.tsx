import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import type { CmsSeoGeneratedLocale } from "@admin/api/modules/cms-seo";
import { cmsApi } from "@admin/api/modules/cms";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { t, msg } from "@admin/common/i18n";

export type PageSeoLocaleDraft = {
  locale: string;
  title: string;
  description: string;
  keywords: string;
  image: { id: string; reference: string } | null;
  noindex: boolean;
};

export function PageSeoGenerateButton({
  label,
  disabled,
  pending,
  onClick,
}: Readonly<{
  label: string;
  disabled: boolean;
  pending: boolean;
  onClick: () => void;
}>) {
  return (
    <LabelIconTooltip label={label}>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        disabled={disabled || pending}
        aria-label={label}
        aria-busy={pending}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        {pending ? <Spinner /> : <Sparkles />}
      </Button>
    </LabelIconTooltip>
  );
}

export async function generatePageSeoCopy(
  form: Readonly<{
    getLocales: () => PageSeoLocaleDraft[];
    setLocales: (locales: PageSeoLocaleDraft[]) => void;
  }>,
  pageId: string,
  locales?: readonly string[],
  successText = msg("Language copy generated. Save changes to keep it."),
) {
  const current = form.getLocales();
  const targets = locales?.length ? [...locales] : current.map((item) => item.locale);
  if (!targets.length) {
    toast.info(t("This site has no supported languages"));
    return;
  }
  const result = await cmsApi.seo.locale.generate({ pageId, locales: targets });
  const latest = form.getLocales();
  const next = mergeGeneratedLocales(latest, result.locales);
  if (next.every((item, index) => sameCopy(item, latest[index]))) {
    toast.info(t("No language copy was generated"));
    return;
  }
  form.setLocales(next);
  toast.success(t(successText));
}

function mergeGeneratedLocales(current: readonly PageSeoLocaleDraft[], generated: readonly CmsSeoGeneratedLocale[]) {
  const byLocale = new Map(generated.map((item) => [item.locale, item]));
  return current.map((item) => {
    const next = byLocale.get(item.locale);
    if (!next) return item;
    return {
      ...item,
      title: next.title || item.title,
      description: next.description || item.description,
      keywords: next.keywords || item.keywords,
    };
  });
}

function sameCopy(left: PageSeoLocaleDraft | undefined, right: PageSeoLocaleDraft | undefined) {
  return left?.title === right?.title
    && left?.description === right?.description
    && left?.keywords === right?.keywords;
}
