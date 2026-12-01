import {
  cmsModuleKindHasPages,
  readThemeInstallDefinition,
  readThemePackage,
  type ThemePackageInstall,
} from "@admin/features/cms/public";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { installApi } from '@admin/api/modules/install';
import { currencySelectOptions } from '@admin/common/utils/currencies';
import { languageSelectOptions } from '@admin/common/utils/languages';
import type {
  InstallSetupPayload,
  InstallSetupResponse,
  ThemeInstallDefinition,
} from '../types';
import { msg } from "@admin/common/i18n";

export { getPublicInstallStatus } from "./install-status-api";

function toInstallSetupRequest(payload: InstallSetupPayload, theme: ThemeInstallDefinition) {
  return {
    account: payload.account,
    name: payload.name,
    password: payload.password,
    email: payload.email ?? undefined,
    siteName: payload.siteName,
    defaultLocale: payload.defaultLocale,
    localeRouting: payload.localeRouting,
    defaultCurrency: payload.defaultCurrency,
    siteHost: payload.siteHost ?? undefined,
    theme,
  };
}

function assertInstallHomeModule(theme: ThemeInstallDefinition) {
  const page = theme.modules?.find((module) => cmsModuleKindHasPages(module.kind ?? "") && module.routePrefix === "");
  if (!page) throw new Error(msg("A page module with kind page and an empty route prefix is required"));
}

const siteNameLimit = 500;
const localeCodePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const currencyCodePattern = /^[a-z]{3}$/;
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export type InstallPrefill = Readonly<{
  siteName?: string;
  defaultLocale?: string;
  defaultCurrency?: string;
  siteHost?: string;
  account?: string;
  name?: string;
  password?: string;
  email?: string;
}>;

export async function readInstallPrefill(): Promise<InstallPrefill> {
  const access = await installApi.settingTicket({ webOrigin: SERVICE_ORIGIN });
  const themePackage = await readThemePackage(access.ticket);
  const siteName = themePackage?.name ?? "";
  return {
    ...(siteName.length > 0 && siteName.length <= siteNameLimit ? { siteName } : {}),
    ...installPrefill(themePackage?.install),
  };
}

function installPrefill(install: ThemePackageInstall | undefined): InstallPrefill {
  if (!install) return {};
  const locale = listed(languageSelectOptions(), install.locale, localeCodePattern);
  const currency = listed(currencySelectOptions(), install.currency, currencyCodePattern);
  const host = hostPattern.test(install.host) ? install.host : "";
  const account = bounded(install.account, 64);
  const name = bounded(install.name, 128);
  const password = install.password.length >= 8
    && install.password.length <= 256
    && /[A-Za-z]/.test(install.password)
    && /\d/.test(install.password)
    ? install.password
    : "";
  const email = install.email && install.email.length <= 320 ? install.email : "";
  return {
    ...(locale ? { defaultLocale: locale } : {}),
    ...(currency ? { defaultCurrency: currency } : {}),
    ...(host ? { siteHost: host } : {}),
    ...(account ? { account } : {}),
    ...(name ? { name } : {}),
    ...(password ? { password } : {}),
    ...(email ? { email } : {}),
  };
}

function listed(options: readonly { value: string }[], value: string, pattern: RegExp) {
  const key = value.trim().toLowerCase();
  if (!pattern.test(key) || !options.some((option) => option.value.toLowerCase() === key)) return "";
  return options.find((option) => option.value.toLowerCase() === key)?.value ?? "";
}

function bounded(value: string, max: number) {
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : "";
}

export async function install(payload: InstallSetupPayload): Promise<InstallSetupResponse> {
  const access = await installApi.settingTicket({ webOrigin: SERVICE_ORIGIN });
  const theme = await readThemeInstallDefinition(access.ticket);
  assertInstallHomeModule(theme);
  return installApi.setup(toInstallSetupRequest(payload, theme));
}
