export const CONFIG_MENU_NODE_KEY = "internal-config";
export const configKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type { ConfigRecord, ConfigValue } from "@admin/api/modules/config";

export function formatConfigValue(value: unknown) {
  return JSON.stringify(value, null, 2);
}
