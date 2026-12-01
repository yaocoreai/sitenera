import { CircleUserRound, KeyRound, LogOut } from "lucide-react";

import { SiteneraLogo } from "@admin/common/ui/sitenera-logo";
import { defineAdminShell } from "@admin/common/shell/definition";
import { APP_NAME, APP_TITLE } from "@admin/config/app";
import {
  adminNavigationProviders,
  adminNavigationTemplate,
} from "@admin/config/navigation";
import { authenticationAccountProvider } from "@admin/features/admin/login/public";
import { siteShellIdentityProvider } from "@admin/features/cms/public";

export const adminShellDefinition = defineAdminShell({
  identity: {
    fallback: {
      visual: { type: "icon", icon: SiteneraLogo },
      title: APP_NAME,
      description: APP_TITLE,
    },
    providers: [siteShellIdentityProvider],
  },
  navigation: {
    template: adminNavigationTemplate,
    providers: adminNavigationProviders,
  },
  account: {
    identityProvider: authenticationAccountProvider,
    groups: [
      {
        key: "account",
        items: [
          {
            type: "link",
            key: "profile-overview",
            label: "Profile",
            href: "/account/profile",
            icon: CircleUserRound,
          },
          {
            type: "link",
            key: "account-credentials",
            label: "Credentials",
            href: "/account/credentials",
            icon: KeyRound,
          },
        ],
      },
      {
        key: "session",
        items: [
          {
            type: "action",
            key: "sign-out",
            label: "Sign out",
            action: "auth.sign-out",
            icon: LogOut,
          },
        ],
      },
    ],
    providers: [],
  },
  header: {
    breadcrumbs: true,
    tools: [
      { type: "locale", key: "locale" },
      { type: "font-size", key: "font-size" },
      { type: "theme-toggle", key: "theme" },
    ],
    providers: [],
  },
});
