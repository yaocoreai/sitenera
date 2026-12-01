export const adminSceneGroup = "admin-ui";
export const adminUiGroup = "admin-ui-dynamic";
export const legacyAdminUiGroup = "admin.ui";
export const adminTranslationGroupsSql = `('${adminSceneGroup}', '${adminUiGroup}', '${legacyAdminUiGroup}')`;

export function isAdminTranslationGroup(groupKey: string) {
  return groupKey === adminSceneGroup || groupKey === adminUiGroup || groupKey === legacyAdminUiGroup;
}

export function sceneTexts(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!Object.values(value).every((text) => typeof text === "string")) return undefined;
  return value as Readonly<Record<string, string>>;
}
