import { loadAdminName } from "@admin/api/http/admin-name";
import { adminIconUrl } from "@admin/api/http/admin-icon";
import { readCurrentCmsSite } from "@admin/api/modules/cms-site";
import { defineAdminShellQueryProvider, type AdminShellIdentityContribution } from "@admin/common/shell/definition";
import {
  siteShellIdentityPatch,
  siteShellIdentityQueryKey,
} from "../lib/site-shell-identity";

export const siteShellIdentityProvider = defineAdminShellQueryProvider({
  key: "cms-site-shell-identity",
  kind: "query",
  enabled: (context) => Boolean(context.scopeId),
  queryKey: (context) => siteShellIdentityQueryKey(context.scopeId),
  load: async () => {
    const [site, name] = await Promise.all([readCurrentCmsSite(), loadAdminName()]);
    return { site, imageUrl: adminIconUrl(), name };
  },
  staleTime: 5 * 60_000,
  gcTime: 30 * 60_000,
  contribute: (data): readonly AdminShellIdentityContribution[] => {
    const patch = siteShellIdentityPatch(data.site, data.imageUrl, data.name);
    if (!patch) return [];
    return [{
      surface: "shell-identity",
      identity: {
        ...(patch.title ? { title: patch.title } : {}),
        ...("description" in patch ? { description: patch.description } : {}),
        ...(patch.imageUrl ? { visual: { type: "image", src: patch.imageUrl, alt: patch.title || "Site" } } : {}),
      },
    }];
  },
});
