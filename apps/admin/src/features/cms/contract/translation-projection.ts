import { isCmsValueTypeName, type CmsValueTypeName } from "./value-type.ts";
import type { CmsResourceValueTypeName } from "./value-resource.ts";

export const cmsTranslationProjections = ["fields", "array", "tree", "string", "code", "document", "json", "skip"] as const;
export type CmsTranslationProjection = (typeof cmsTranslationProjections)[number];

type TranslationScalarType = Exclude<CmsValueTypeName, CmsResourceValueTypeName>;

const scalarTranslations = {
  text: "string",
  textarea: "string",
  markdown: "document",
  rich: "document",
  html: "document",
  code: "code",
  number: "skip",
  slider: "skip",
  point: "skip",
  points: "skip",
  switch: "skip",
  select: "skip",
  color: "skip",
  date: "skip",
  time: "skip",
  datetime: "skip",
  object: "fields",
  array: "array",
  tree: "tree",
  table: "json",
  json: "json",
  price: "skip",
  link: "skip",
  links: "skip",
} as const satisfies Record<TranslationScalarType, CmsTranslationProjection>;

type CmsValueTypeTranslationMap = {
  readonly [Type in CmsValueTypeName]: Type extends CmsResourceValueTypeName
    ? "skip"
    : (typeof scalarTranslations)[Type & TranslationScalarType];
};

const resourceTranslations = {
  file: "skip",
  files: "skip",
  image: "skip",
  images: "skip",
  audio: "skip",
  audios: "skip",
  video: "skip",
  videos: "skip",
  module: "skip",
  modules: "skip",
} as const satisfies Record<CmsResourceValueTypeName, "skip">;

export const cmsValueTypeTranslations = {
  ...scalarTranslations,
  ...resourceTranslations,
} as CmsValueTypeTranslationMap;

export type CmsProjectionValueType<Projection extends CmsTranslationProjection> = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeTranslations)[Type] extends Projection ? Type : never
}[CmsValueTypeName];

export type CmsDocumentValueType = CmsProjectionValueType<"document">;
export type CmsStringValueType = CmsProjectionValueType<"string">;
export type CmsJsonValueType = CmsProjectionValueType<"json">;

export function isCmsValueProjection<Projection extends CmsTranslationProjection>(type: string, projection: Projection): type is CmsProjectionValueType<Projection> {
  return isCmsValueTypeName(type) && cmsValueTypeTranslations[type] === projection;
}

export function isCmsDocumentValueType(type: string): type is CmsDocumentValueType {
  return isCmsValueProjection(type, "document");
}

export function cmsValueTypeTranslation(type: string): CmsTranslationProjection {
  return isCmsValueTypeName(type) ? cmsValueTypeTranslations[type] : "skip";
}
