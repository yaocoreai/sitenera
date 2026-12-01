export const ADMIN_DEFAULT_HOME_PATH = "/dashboard";
export const ADMIN_INSTALL_PATH = "/install";
export const ADMIN_LOGIN_PATH = "/login";

export const authConfig = {
  loginPath: ADMIN_LOGIN_PATH,
  installPath: ADMIN_INSTALL_PATH,
  defaultAuthenticatedPath: ADMIN_DEFAULT_HOME_PATH,
  blockedRedirectPrefixes: [ADMIN_LOGIN_PATH, ADMIN_INSTALL_PATH],
} as const;
