export const cmsSummaryRoles = ["title", "image"] as const;

export type CmsSummaryRole = (typeof cmsSummaryRoles)[number];

export function isCmsSummaryRole(value: unknown): value is CmsSummaryRole {
  return typeof value === "string" && (cmsSummaryRoles as readonly string[]).includes(value);
}
