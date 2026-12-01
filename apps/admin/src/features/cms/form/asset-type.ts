import { cmsValueTypesForResource } from "../contract/value-resource";
import { assetCmsFormControls } from "./controls";
import { builtinCmsType } from "./type-registration";

export const assetCmsType = builtinCmsType("asset", cmsValueTypesForResource("asset"), assetCmsFormControls);
