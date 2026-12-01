export const cmsFieldKeyPattern = /^[a-z][A-Za-z0-9_-]*$/;

export const cmsTreeReservedFieldKeys = new Set(["id", "children"]);

export type CmsColumnFormSource = Readonly<{ field: string; key?: string }>;

export function parseCmsColumnForm(value: string | undefined): CmsColumnFormSource | undefined {
  if (typeof value !== "string") return undefined;
  const parts = value.split(".");
  if (parts.length < 1 || parts.length > 2 || parts.some((part) => !cmsFieldKeyPattern.test(part))) return undefined;
  return { field: parts[0]!, ...(parts[1] ? { key: parts[1] } : {}) };
}
