import { defineResourcePickerAdapter } from "@admin/common/agent/picker";
import type { FieldValues } from 'react-hook-form';
import { lazyFormControl } from "@admin/common/form/lazy-control";
import { clearAgentSelection } from "@admin/common/form/agent-values";
import type { FormControlComponent, FormControlRegistry, FormControlRegistration } from "@admin/common/form/types";
import { cmsFormControlKeys, cmsParagraphControlName, type CmsFormControlKey } from './cms-form-control-keys';
import { cmsPlainControlNames } from './plain-controls';
import { cmsLinkControlName, cmsResourceControlNames, cmsTableControlName } from './reference-controls';
import { CmsParagraphControl } from "./paragraph-control";
import { CmsPointControl } from "./point-control";
import { CmsPointsControl } from "./points-control";
import { CmsPriceControl } from "./price-control";
import { cmsRichTextAgentCodec } from "./rich-text-agent-codec";
import { cmsAssetAgentValue } from "./asset-agent-value";
import {
  cmsAssetReferenceCodec, cmsJsonCodec, cmsLinkReferenceCodec, cmsModuleReferenceCodec,
  cmsPointCodec, cmsPointsCodec, cmsPriceAgentValue, cmsTableAgentCodec,
} from "./agent-values";
import { cmsHtmlAgentCodec, cmsMarkdownAgentCodec } from "./markup-agent-codecs";

const CmsAssetControl = lazyFormControl(async () => (await import("./asset-control")).CmsAssetControl);
const CmsLinkControl = lazyFormControl(async () => (await import("./link-control")).CmsLinkControl);
const CmsModuleControl = lazyFormControl(async () => (await import("./reference-control")).CmsModuleControl);
const CmsHtmlControl = lazyFormControl(async () => (await import("./html-control")).CmsHtmlControl);
const CmsMarkdownControl = lazyFormControl(async () => (await import("./markdown-control")).CmsMarkdownControl);
const CmsRichTextControl = lazyFormControl(async () => (await import("./rich-text-control")).CmsRichTextControl);
const CmsTableControl = lazyFormControl(async () => (await import("./table-control")).CmsTableControl);
const CmsJsonControl = lazyFormControl(async () => (await import("./json-control")).CmsJsonControl);

export const cmsFormControls = {
  [cmsResourceControlNames.asset]: {
    component: CmsAssetControl, agent: defineResourcePickerAdapter("asset", "Choose existing assets of the field's media type. Browse or search by asset name."), agentValue: cmsAssetAgentValue,
    agentCodec: cmsAssetReferenceCodec,
  },
  [cmsResourceControlNames.module]: {
    component: CmsModuleControl, agent: defineResourcePickerAdapter("moduleEntry", "Choose existing entries from the allowed CMS module. Use the listed sources and search by title."), agentValue: clearAgentSelection("the entry picker"),
    agentCodec: cmsModuleReferenceCodec,
  },
  [cmsLinkControlName]: {
    component: CmsLinkControl, agent: defineResourcePickerAdapter("link", "Choose an existing link, eligible asset or CMS page entry. Confirm the outer link editor when it opens."), agentValue: clearAgentSelection("the link editor"),
    agentCodec: cmsLinkReferenceCodec,
  },
  [cmsPlainControlNames.html]: { component: CmsHtmlControl, agent: defineResourcePickerAdapter("editor", undefined, "editor"), agentCodec: cmsHtmlAgentCodec },
  [cmsPlainControlNames.markdown]: { component: CmsMarkdownControl, agent: defineResourcePickerAdapter("editor", undefined, "editor"), agentCodec: cmsMarkdownAgentCodec },
  [cmsPlainControlNames.rich]: { component: CmsRichTextControl, agent: defineResourcePickerAdapter("editor", undefined, "editor"), agentCodec: cmsRichTextAgentCodec },
  [cmsTableControlName]: { component: CmsTableControl, agentCodec: cmsTableAgentCodec },
  [cmsPlainControlNames.json]: { component: CmsJsonControl, agentCodec: cmsJsonCodec },
  [cmsPlainControlNames.price]: { component: CmsPriceControl, agentValue: cmsPriceAgentValue },
  [cmsPlainControlNames.point]: { component: CmsPointControl, agentCodec: cmsPointCodec },
  [cmsPlainControlNames.points]: { component: CmsPointsControl, agentCodec: cmsPointsCodec },
  [cmsParagraphControlName]: { component: CmsParagraphControl, agentValue: () => false },
} satisfies Record<CmsFormControlKey, FormControlComponent<FieldValues> | FormControlRegistration>;

for (const key of cmsFormControlKeys) {
  if (!cmsFormControls[key]) throw new Error(`CMS form control ${key} is not registered`);
}
if (Object.keys(cmsFormControls).length !== cmsFormControlKeys.length) {
  throw new Error('CMS form controls do not match cmsFormControlKeys');
}

function pickCmsFormControls(keys: readonly CmsFormControlKey[]): FormControlRegistry {
  const picked: FormControlRegistry = {};
  for (const key of keys) picked[key] = cmsFormControls[key];
  return picked;
}

export const defaultCmsFormControls = pickCmsFormControls([
  cmsPlainControlNames.html,
  cmsPlainControlNames.markdown,
  cmsPlainControlNames.rich,
  cmsTableControlName,
  cmsPlainControlNames.json,
  cmsPlainControlNames.price,
  cmsPlainControlNames.point,
  cmsPlainControlNames.points,
  cmsParagraphControlName,
]);

export const linkCmsFormControls = pickCmsFormControls([cmsLinkControlName]);
export const assetCmsFormControls = pickCmsFormControls([cmsResourceControlNames.asset]);
export const moduleCmsFormControls = pickCmsFormControls([cmsResourceControlNames.module]);
