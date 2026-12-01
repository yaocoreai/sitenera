export const cmsRecordStatuses = ["active", "inactive"] as const;
export type CmsRecordStatus = (typeof cmsRecordStatuses)[number];

export function isCmsRecordStatus(value: unknown): value is CmsRecordStatus {
  return typeof value === "string" && (cmsRecordStatuses as readonly string[]).includes(value);
}
