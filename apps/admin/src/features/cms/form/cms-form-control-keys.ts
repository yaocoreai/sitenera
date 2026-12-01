import { cmsPlainControlNames } from "./plain-controls";
import {
  cmsLinkControlName,
  cmsResourceControlNames,
  cmsTableControlName,
} from "./reference-controls";

export const cmsParagraphControlName = "cms-paragraph" as const;

export const cmsFormControlKeys = [
  cmsResourceControlNames.asset,
  cmsResourceControlNames.module,
  cmsLinkControlName,
  cmsPlainControlNames.html,
  cmsPlainControlNames.markdown,
  cmsPlainControlNames.rich,
  cmsTableControlName,
  cmsPlainControlNames.json,
  cmsPlainControlNames.price,
  cmsPlainControlNames.point,
  cmsPlainControlNames.points,
  cmsParagraphControlName,
] as const;

export type CmsFormControlKey = (typeof cmsFormControlKeys)[number];

type ValueTypeControlName =
  | Extract<(typeof cmsPlainControlNames)[keyof typeof cmsPlainControlNames], `cms-${string}`>
  | (typeof cmsResourceControlNames)[keyof typeof cmsResourceControlNames]
  | typeof cmsLinkControlName
  | typeof cmsTableControlName;

type ValueControlsListed = ValueTypeControlName extends CmsFormControlKey ? true : never;
const valueControlsListed: ValueControlsListed = true;
void valueControlsListed;
