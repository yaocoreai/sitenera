import { siteLocaleRoutings } from "@service/features/cms/contract/locale-routing.ts";
import { themeInstallSchema } from "../cms/service.ts";
import { defineValidator } from "../../common/route/validator.ts";

const passwordCharset = {
  name: "password_charset",
  message: "Password must contain letters and numbers",
  validate: (value: string) => /[A-Za-z]/.test(value) && /\d/.test(value),
} as const;

export const installValidator = defineValidator((s) => {
  return {
    settingTicket: s.object({
      webOrigin: s.string().trim().min(1).max(200),
    }).strip(),
    setup: s.object({
      account: s.string().trim().min(1).max(64),
      name: s.string().trim().min(1).max(128),
      email: s.string().trim().lowercase().max(320).optional(),
      password: s.string().min(8).max(256).check(s.check(passwordCharset)),
      siteName: s.string().trim().min(1).max(500),
      defaultLocale: s.string().trim().min(1).max(35),
      localeRouting: s.enum(siteLocaleRoutings).optional(),
      defaultCurrency: s.string().trim().length(3),
      siteHost: s.string().trim().max(255).optional(),
      theme: themeInstallSchema(s).optional(),
    }).strip(),
  };
});
