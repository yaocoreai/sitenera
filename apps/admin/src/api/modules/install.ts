import { requestService } from "../http/function";
import { readPublicJson } from "../http/public-json";
import type { SiteLocaleRouting } from "../../features/cms/public.ts";
import type { ThemeInstallDefinition } from "./cms-sync";
import type { AdminSession } from "./session";

export type { ThemeInstallDefinition, ThemeInstallProperty } from "./cms-sync";

export type InstallStatus = Readonly<{
  installed: boolean;
  skipLogin: boolean;
  ops: boolean;
  user?: AdminSession["user"];
  session?: AdminSession["session"];
}>;

export type InstallSetup = Readonly<{
  account: string;
  name: string;
  email?: string;
  password: string;
  siteName: string;
  defaultLocale: string;
  localeRouting?: SiteLocaleRouting;
  defaultCurrency: string;
  siteHost?: string;
  theme?: ThemeInstallDefinition;
}>;

export type InstallSetupResult = Readonly<{
  id: string;
  account: string;
  name: string;
  email: string | null;
  installed: true;
}>;

export const installApi = {
  status: () => readPublicJson<InstallStatus>("public/install/status"),
  settingTicket: (input: { webOrigin: string }) =>
    requestService<{ ticket: string; webOrigin: string }>("POST", "public/install/setting-ticket", input),
  setup: (input: InstallSetup) =>
    requestService<InstallSetupResult>("POST", "public/install/setup", input),
};
