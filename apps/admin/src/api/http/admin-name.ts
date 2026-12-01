import { readPublicJson } from "./public-json";
import { msg } from "@admin/common/i18n";

export const defaultAdminName = msg("Sitenera");

let pending: Promise<string> | undefined;

export function loadAdminName() {
  pending ??= readPublicJson<{ name?: string }>("public/admin/name").then((data) => {
    const name = typeof data?.name === "string" ? data.name.trim() : "";
    return name || defaultAdminName;
  }).catch(() => {
    pending = undefined;
    return defaultAdminName;
  });
  return pending;
}
