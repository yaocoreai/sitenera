export const cmsValueWalks = ["none", "object", "array", "tree"] as const;
export type CmsValueWalk = (typeof cmsValueWalks)[number];
export type CmsBranchValueType = Exclude<CmsValueWalk, "none">;
