export const cmsValueTypeNames = [
  "text", "textarea", "markdown", "rich", "html", "code", "number", "slider", "point", "points", "switch", "select", "color", "date", "time", "datetime", "object", "array", "tree", "table",
  "json", "price",
  "file", "image", "audio", "video", "files", "images", "audios", "videos", "link", "links", "module", "modules",
] as const;

export type CmsValueTypeName = (typeof cmsValueTypeNames)[number];

export type UniqueStringList<T extends readonly string[], Seen = never> =
  T extends readonly [infer Head, ...infer Tail]
    ? Head extends string
      ? Head extends Seen
        ? never
        : Tail extends readonly string[]
          ? UniqueStringList<Tail, Seen | Head>
          : true
      : never
    : true;

type ValueTypeNamesAreUnique = UniqueStringList<typeof cmsValueTypeNames> extends true ? true : never;
const valueTypeNamesAreUnique: ValueTypeNamesAreUnique = true;
void valueTypeNamesAreUnique;

export type CmsNamedValueType<T extends CmsValueTypeName> = T;

export function isCmsValueTypeName(value: unknown): value is CmsValueTypeName {
  return typeof value === "string" && (cmsValueTypeNames as readonly string[]).includes(value);
}
