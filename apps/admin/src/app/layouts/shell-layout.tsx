import { useMemo } from "react";
import { Outlet, useLocation, useMatches, useSearchParams } from "react-router";

import { useAdminShell } from "@admin/common/shell/use-admin-shell";
import { usePathname } from "@admin/common/navigation";
import { AdminAssistantShell, assistantConversationKey } from "@admin/features/admin/assistant/public";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { adminShellDefinition } from "@admin/config/shell";
import { resolveAgentPage, type AdminAgentRoute } from "@admin/common/agent/pages";
import { PageAgentFactoryContext, useRoutePageAgent } from "@admin/common/agent/runtime";
import { useLocale } from "@admin/common/i18n";
import { useCmsSite } from "@admin/features/cms/public";
import { useAuth } from "@admin/features/admin/login/public";
import { useInstallStatus } from "@admin/features/install/public";

export function ShellLayout() {
  const pathname = usePathname() ?? "/";
  const auth = useAuth();
  const site = useCmsSite();
  const locale = useLocale();
  const match = useMatches().at(-1);
  const [search] = useSearchParams();
  const location = useLocation();
  const handle = match?.handle as Pick<AdminAgentRoute, "loadAgent" | "layout"> | undefined;
  const pageAgent = useRoutePageAgent(handle?.loadAgent);
  const pageContext = pageAgent && match ? {
    ...resolveAgentPage(match.id, pageAgent.agent, search, match.params),
    siteId: site.activeSiteId,
    locale,
  } : null;
  const context = useMemo(
    () => ({
      pathname,
      scopeId: site.activeSiteId,
      account: auth.user
        ? {
            id: auth.user.id,
            title: auth.user.name,
            description: auth.user.account,
          }
        : undefined,
    }),
    [auth.user, pathname, site.activeSiteId],
  );
  const signOut = auth.signOut;
  const actionHandlers = useMemo(
    () => ({
      "auth.sign-out": () => {
        void signOut();
      },
    }),
    [signOut],
  );
  const model = useAdminShell(adminShellDefinition, context, actionHandlers);
  const installStatus = useInstallStatus();
  const conversationKey = auth.user && installStatus.data
    ? assistantConversationKey(SERVICE_ORIGIN, auth.user.id, Boolean(installStatus.data.ops))
    : undefined;
  const shellModel = useMemo(
    () => (installStatus.data?.ops ? { ...model, mark: "OPS" } : model),
    [installStatus.data?.ops, model],
  );

  return (
    <AdminAssistantShell key={conversationKey ?? auth.user?.id} conversationKey={conversationKey} model={shellModel} layout={handle?.layout} pageInstructions={pageContext?.instructions} pageNavigation={{
      key: JSON.stringify([location.key, site.activeSiteId, locale]),
      identity: JSON.stringify([location.pathname, site.activeSiteId, locale]),
      search: location.search,
    }} page={pageContext ? {
      pageId: pageContext.pageId,
      feature: pageContext.feature,
      guideSlug: pageContext.guideSlug,
      view: pageContext.view,
      moduleId: pageContext.params.moduleId,
      siteId: pageContext.siteId || undefined,
      locale: pageContext.locale,
    } : undefined}>
      <PageAgentFactoryContext.Provider value={pageAgent?.createContext}>
        <Outlet context={pageContext} />
      </PageAgentFactoryContext.Provider>
    </AdminAssistantShell>
  );
}
