import { cmsValueTypeNames } from "../contract/value-type";
import { cmsValueTypeResource, isCmsLinkValueType } from "../contract/value-resource";
import { defaultCmsFormControls } from "./controls";
import { builtinCmsType } from "./type-registration";

export const defaultCmsType = builtinCmsType("default", [
  ...cmsValueTypeNames.filter((type) => cmsValueTypeResource(type) === null && !isCmsLinkValueType(type)),
  "paragraph",
], defaultCmsFormControls);
