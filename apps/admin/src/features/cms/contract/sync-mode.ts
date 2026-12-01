export const cmsSyncModes = ["add", "replace"] as const;
export type CmsSyncMode = (typeof cmsSyncModes)[number];
