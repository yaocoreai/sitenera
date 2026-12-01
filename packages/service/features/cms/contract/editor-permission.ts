export const cmsEditorPermissions = ["setting", "preview"] as const;
export type CmsEditorPermission = (typeof cmsEditorPermissions)[number];
