import { assetCmsType } from "@admin/features/cms/form/asset-type";
import { defaultCmsType } from "@admin/features/cms/form/default-type";
import { linkCmsType } from "@admin/features/cms/form/link-type";
import { moduleCmsType } from "@admin/features/cms/form/module-type";
import { builtinFormType } from "@admin/common/form/form-control-registry";
import { defineAppForm } from "@admin/common/form/registry";
import { surveyCmsType } from "@admin/features/survey/cms-type";

export const appForm = defineAppForm({
  registrations: [
    builtinFormType, // input password number textarea code markdown richtext tiptap select autocomplete tree-select cascader radio slider slider-range number-range switch checkbox upload date-picker date-range-picker datetime-picker datetime-range-picker time-picker time-range-picker color-picker tab-group step-group tag-group divider heading alert display hidden object array tree
    defaultCmsType, // text textarea markdown rich html code number slider point points switch select color date time datetime object array tree table json price paragraph
    linkCmsType, // link links
    assetCmsType, // file image audio video files images audios videos
    moduleCmsType, // module modules
    surveyCmsType, // survey surveys
  ],
});
