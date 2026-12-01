export const authSessionMaxAgeSeconds = 60 * 60 * 24 * 30;
export const authAccessMaxAgeSeconds = 15 * 60;
export const authPasswordResetMaxAgeSeconds = 30 * 60;
export const authSessionPurpose = "auth.session";
export const authAccessPurpose = "auth.access";
export const authPasswordResetPurpose = "auth.password-reset";
export const authVariablesLimit = 4096;

const appClientTypes = new Set(["app", "ios", "android"]);

export type AuthUser = Readonly<{
  id: string;
  account: string | null;
  name: string | null;
  email: string | null;
  status: string | null;
}>;

export type AuthVariables = Readonly<Record<string, unknown>>;

export type AuthPrincipal = Readonly<{
  audience: string;
  sessionId: string;
  accountId: string;
  expiresAt: string;
  user: AuthUser;
  variables: AuthVariables;
}>;

export function authVariablesFit(value: AuthVariables) {
  return JSON.stringify(value).length <= authVariablesLimit;
}

export function isAppClientType(value: string) {
  return appClientTypes.has(value);
}

export function authAccessCookieName(appName: string, audience: string) {
  return `${appName}_${audience}_access`;
}

export function authRefreshCookieName(appName: string, audience: string) {
  return `${appName}_${audience}_refresh`;
}
