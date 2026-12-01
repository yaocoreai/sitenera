import { cmsLinkValueTypes } from "../contract/value-resource";
import { linkCmsFormControls } from "./controls";
import { builtinCmsType } from "./type-registration";

export const linkCmsType = builtinCmsType("link", cmsLinkValueTypes, linkCmsFormControls);
