import type { CmsValueTypeName, UniqueStringList } from "./value-type.ts";

const cmsValueTypeLocalizable = {
  text: true,
  textarea: true,
  markdown: true,
  rich: true,
  html: true,
  code: false,
  number: false,
  slider: false,
  point: false,
  points: false,
  switch: false,
  select: false,
  color: false,
  date: false,
  time: false,
  datetime: false,
  object: true,
  array: true,
  tree: true,
  table: true,
  json: false,
  price: false,
  file: false,
  image: false,
  audio: false,
  video: false,
  files: false,
  images: false,
  audios: false,
  videos: false,
  link: false,
  links: false,
  module: false,
  modules: false,
} as const satisfies Record<CmsValueTypeName, boolean>;

export const cmsLocalizableValueTypeNames = [
  "text",
  "textarea",
  "markdown",
  "html",
  "rich",
  "object",
  "array",
  "tree",
  "table",
] as const satisfies readonly CmsValueTypeName[];

type LocalizableName = {
  [Type in CmsValueTypeName]: (typeof cmsValueTypeLocalizable)[Type] extends true ? Type : never
}[CmsValueTypeName];
type LocalizableNamesCover = [(typeof cmsLocalizableValueTypeNames)[number]] extends [LocalizableName]
  ? [LocalizableName] extends [(typeof cmsLocalizableValueTypeNames)[number]] ? true : never
  : never;
const localizableNamesCover: LocalizableNamesCover = true;
void localizableNamesCover;
void cmsValueTypeLocalizable;
type LocalizableNamesAreUnique = UniqueStringList<typeof cmsLocalizableValueTypeNames> extends true ? true : never;
const localizableNamesAreUnique: LocalizableNamesAreUnique = true;
void localizableNamesAreUnique;

const localizableTypes = new Set<string>(cmsLocalizableValueTypeNames);

export function isCmsLocalizableValueType(type: string) {
  return localizableTypes.has(type);
}
