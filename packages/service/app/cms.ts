import { assetCmsType } from "../features/cms/asset/type.ts";
import { linkCmsType } from "../features/cms/link/type.ts";
import { defaultCmsType } from "../features/cms/value/builtins.ts";
import { moduleCmsType } from "../features/cms/module/type.ts";
import { defineCms, resetCmsAssembly } from "../features/cms/type-catalog.ts";
import { surveyCmsType } from "../features/survey/cms-type.ts";

resetCmsAssembly();
export const appCms = defineCms({
  registrations: [
    defaultCmsType, // text textarea markdown html rich code number slider point points switch select color date time datetime object array tree table json price
    linkCmsType, // link links
    assetCmsType, // file image audio video files images audios videos
    moduleCmsType, // module modules
    surveyCmsType, // survey surveys
  ],
});
