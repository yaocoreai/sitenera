import { PageHeader } from "@admin/common/shell/page-header";
import { SliderChallengeDemo } from "../components/slider-challenge-demo";
import { t } from "@admin/common/i18n";


export default function SliderChallengeDemoPage() {
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader
        title={t("Slider challenge demo")}
        description={t("The public-site puzzle. Open it beside the action, then slide the piece into the hole.")}
      />
      <SliderChallengeDemo />
    </div>
  );
}
