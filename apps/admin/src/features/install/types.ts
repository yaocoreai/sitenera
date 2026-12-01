import type { SiteLocaleRouting } from "@admin/features/cms/public";
export type { InstallSetupResult as InstallSetupResponse, InstallStatus, ThemeInstallDefinition, ThemeInstallProperty } from '@admin/api/modules/install';

export interface InstallSetupPayload {
  account: string;
  email?: string | null;
  name: string;
  password: string;
  siteName: string;
  defaultLocale: string;
  localeRouting: SiteLocaleRouting;
  defaultCurrency: string;
  siteHost?: string | null;
}
