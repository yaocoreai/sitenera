export const cmsVisibilities = ["public", "private"] as const;
export type CmsVisibility = (typeof cmsVisibilities)[number];

export function isCmsVisibility(value: unknown): value is CmsVisibility {
  return typeof value === "string" && (cmsVisibilities as readonly string[]).includes(value);
}
