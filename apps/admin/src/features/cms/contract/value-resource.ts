import { isCmsAssetType, type CmsAssetType } from "./resource-ref.ts";
import type { CmsResourceName } from "./resource-name.ts";
import { cmsValueTypeNames, type CmsValueTypeName } from "./value-type.ts";
import type { CmsValueWalk } from "./value-walk.ts";

const cmsValueTypeShapes = {
  text: { resource: null, many: false, item: null, walk: "none" },
  textarea: { resource: null, many: false, item: null, walk: "none" },
  markdown: { resource: null, many: false, item: null, walk: "none" },
  rich: { resource: null, many: false, item: null, walk: "none" },
  html: { resource: null, many: false, item: null, walk: "none" },
  code: { resource: null, many: false, item: null, walk: "none" },
  number: { resource: null, many: false, item: null, walk: "none" },
  slider: { resource: null, many: false, item: null, walk: "none" },
  point: { resource: null, many: false, item: null, walk: "none" },
  points: { resource: null, many: false, item: null, walk: "none" },
  switch: { resource: null, many: false, item: null, walk: "none" },
  select: { resource: null, many: false, item: null, walk: "none" },
  color: { resource: null, many: false, item: null, walk: "none" },
  date: { resource: null, many: false, item: null, walk: "none" },
  time: { resource: null, many: false, item: null, walk: "none" },
  datetime: { resource: null, many: false, item: null, walk: "none" },
  object: { resource: null, many: false, item: null, walk: "object" },
  array: { resource: null, many: false, item: null, walk: "array" },
  tree: { resource: null, many: false, item: null, walk: "tree" },
  table: { resource: null, many: false, item: null, walk: "none" },
  json: { resource: null, many: false, item: null, walk: "none" },
  price: { resource: null, many: false, item: null, walk: "none" },
  file: { resource: "asset", many: false, item: null, walk: "none" },
  image: { resource: "asset", many: false, item: null, walk: "none" },
  audio: { resource: "asset", many: false, item: null, walk: "none" },
  video: { resource: "asset", many: false, item: null, walk: "none" },
  files: { resource: "asset", many: true, item: "file", walk: "none" },
  images: { resource: "asset", many: true, item: "image", walk: "none" },
  audios: { resource: "asset", many: true, item: "audio", walk: "none" },
  videos: { resource: "asset", many: true, item: "video", walk: "none" },
  link: { resource: null, many: false, item: null, walk: "none" },
  links: { resource: null, many: true, item: "link", walk: "none" },
  module: { resource: "module", many: false, item: null, walk: "none" },
  modules: { resource: "module", many: true, item: "module", walk: "none" },
} as const satisfies Record<CmsValueTypeName, {
  resource: CmsResourceName | null;
  many: boolean;
  item: CmsValueTypeName | null;
  walk: CmsValueWalk;
}>;

export const cmsValueTypeResources = Object.fromEntries(
  cmsValueTypeNames.map((type) => [type, cmsValueTypeShapes[type].resource]),
) as { readonly [Type in CmsValueTypeName]: (typeof cmsValueTypeShapes)[Type]["resource"] };

export type CmsModuleValueTypeName = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeShapes)[Type]["resource"] extends "module" ? Type : never
}[CmsValueTypeName];

export type CmsResourceValueTypeName = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeShapes)[Type]["resource"] extends null ? never : Type
}[CmsValueTypeName];

export type CmsLinkValueTypeName = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeShapes)[Type]["item"] extends "link"
    ? Type
    : Type extends "link" ? Type : never
}[CmsValueTypeName];

export const cmsLinkValueTypes = cmsValueTypeNames.filter((type): type is CmsLinkValueTypeName => (cmsValueTypeShapes[type].item ?? type) === "link");

export function isCmsLinkValueType(type: string): type is CmsLinkValueTypeName {
  return (cmsLinkValueTypes as readonly string[]).includes(type);
}

export type CmsListedValueTypeName = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeShapes)[Type]["many"] extends true
    ? (typeof cmsValueTypeShapes)[Type]["walk"] extends "none" ? Type : never
    : never
}[CmsValueTypeName];

export function cmsValueTypeResource(type: CmsValueTypeName): CmsResourceName | null {
  return cmsValueTypeShapes[type].resource;
}

export function cmsValueTypeShape(type: CmsValueTypeName) {
  return cmsValueTypeShapes[type];
}

export function cmsAssetKindForValueType(type: CmsValueTypeName): CmsAssetType {
  const shape = cmsValueTypeShapes[type];
  const kind = shape.item ?? type;
  if (shape.resource !== "asset" || !isCmsAssetType(kind)) throw new Error(`CMS ${type} is not an asset value type`);
  return kind;
}

export const cmsModuleValueTypes = cmsValueTypeNames.filter((type) => cmsValueTypeShapes[type].resource === "module");

export function cmsValueTypesForResource(resource: CmsResourceName) {
  return cmsValueTypeNames.filter((type) => cmsValueTypeShapes[type].resource === resource);
}
