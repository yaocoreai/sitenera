import { SERVICE_ORIGIN } from "./origin";
import { adminIconPath } from "./admin-icon-path";

export { adminIconPath } from "./admin-icon-path";

export function adminIconUrl() {
  return new URL(adminIconPath, SERVICE_ORIGIN).href;
}
