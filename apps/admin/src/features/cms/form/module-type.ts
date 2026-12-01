import { cmsModuleValueTypes } from "../contract/value-resource";
import { moduleCmsFormControls } from "./controls";
import { builtinCmsType } from "./type-registration";

export const moduleCmsType = builtinCmsType("module", cmsModuleValueTypes, moduleCmsFormControls);
