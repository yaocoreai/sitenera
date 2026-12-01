import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type {
  AdminShellActionHandler,
  AdminShellContribution,
  AdminShellDefinition,
  AdminShellProvider,
  AdminShellProviderContext,
  AdminShellQueryProvider,
} from "./definition";
import { resolveBreadcrumbSegments } from "./breadcrumbs";
import { materializeAdminNavigation } from "./navigation-materializer";
import { resolveAdminNavigationMatch } from "./navigation-match";
import {
  materializeAccount,
  materializeHeaderTools,
  materializeIdentitySwitcher,
  materializeShellIdentity,
} from "./shell-materializer";
import { resolveMessage, useLocale, useThemeSourceLabel } from "@admin/common/i18n";
import { useTranslationVersion } from "@admin/common/i18n/react";
import {
  localizeAccountGroups,
  localizeHeaderTools,
  localizeIdentitySwitcher,
  presentNavigation,
} from "./localize";
import type { AdminShellViewModel } from "./shell";

const defaultStaleTime = 5 * 60_000;
const defaultGcTime = 30 * 60_000;

type ProviderRegistration = Readonly<{
  provider: AdminShellProvider;
  surface: AdminShellContribution["surface"];
}>;

function collectProviders(
  definition: AdminShellDefinition,
): readonly ProviderRegistration[] {
  return [
    ...definition.identity.providers.map((provider) => ({
      provider,
      surface: "shell-identity" as const,
    })),
    ...(definition.identity.switcherProvider
      ? [
          {
            provider: definition.identity.switcherProvider,
            surface: "identity-switcher" as const,
          },
        ]
      : []),
    ...definition.navigation.providers.map((provider) => ({
      provider,
      surface: "navigation" as const,
    })),
    ...(definition.account.identityProvider
      ? [
          {
            provider: definition.account.identityProvider,
            surface: "account-identity" as const,
          },
        ]
      : []),
    ...definition.account.providers.map((provider) => ({
      provider,
      surface: "account-menu" as const,
    })),
    ...definition.header.providers.map((provider) => ({
      provider,
      surface: "header-tools" as const,
    })),
  ];
}

export function useAdminShell(
  definition: AdminShellDefinition,
  context: AdminShellProviderContext,
  actionHandlers: Readonly<Record<string, AdminShellActionHandler>>,
): AdminShellViewModel {
  const locale = useLocale();
  const translationVersion = useTranslationVersion();
  const themeSourceLabel = useThemeSourceLabel();
  const registrations = useMemo(
    () => collectProviders(definition),
    [definition],
  );
  const queryRegistrations = registrations.filter(
    (
      registration,
    ): registration is ProviderRegistration & {
      provider: AdminShellQueryProvider;
    } => registration.provider.kind === "query",
  );
  const queryResults = useQueries({
    queries: queryRegistrations.map(({ provider }) => ({
      queryKey: provider.queryKey(context),
      queryFn: () => provider.load(context),
      enabled: provider.enabled(context),
      staleTime: provider.staleTime ?? defaultStaleTime,
      gcTime: provider.gcTime ?? defaultGcTime,
    })),
  });

  return useMemo(() => {
    const providerKeys = new Set<string>();
    for (const { provider } of registrations) {
      if (providerKeys.has(provider.key))
        throw new Error(`Duplicate admin shell provider: ${provider.key}`);
      providerKeys.add(provider.key);
    }
    const contributions: AdminShellContribution[] = [];
    let queryIndex = 0;
    for (const { provider, surface } of registrations) {
      const append = (items: readonly AdminShellContribution[]) => {
        for (const item of items) {
          if (item.surface !== surface)
            throw new Error(
              `Admin shell provider ${provider.key} cannot contribute to ${item.surface}`,
            );
          contributions.push(item);
        }
      };
      if (provider.kind === "context") {
        append(provider.contribute(context));
        continue;
      }
      const result = queryResults[queryIndex++];
      if (result?.data !== undefined)
        append(provider.contribute(result.data, context));
    }
    const menus = presentNavigation(
      locale,
      themeSourceLabel,
      materializeAdminNavigation(
        definition.navigation.template,
        contributions.flatMap((item) =>
          item.surface === "navigation" ? [item.contribution] : [],
        ),
      ),
    );
    const activeMatch = resolveAdminNavigationMatch(context.pathname, menus);
    const account = materializeAccount(
      definition.account.groups,
      contributions,
      actionHandlers,
    );
    const identitySwitcher = materializeIdentitySwitcher(
      contributions,
      actionHandlers,
    );
    return {
      pathname: context.pathname,
      identity: materializeShellIdentity(definition.identity.fallback, contributions),
      ...(identitySwitcher
        ? { identitySwitcher: localizeIdentitySwitcher(locale, identitySwitcher) }
        : {}),
      menus,
      activeMenuKey: activeMatch?.menu.key,
      ...(account.identity
        ? {
            account: {
              identity: account.identity,
              groups: localizeAccountGroups(locale, account.groups),
            },
          }
        : {}),
      header: {
        breadcrumbs: definition.header.breadcrumbs
          ? resolveBreadcrumbSegments(context.pathname, menus).map(
              (segment) => ({
                ...segment,
                label: themeSourceLabel(segment.label) ?? resolveMessage(segment.label),
              }),
            )
          : [],
        tools: localizeHeaderTools(
          locale,
          materializeHeaderTools(
            definition.header.tools,
            contributions,
            actionHandlers,
          ),
        ),
      },
    };
  }, [actionHandlers, context, definition, locale, queryResults, registrations, themeSourceLabel, translationVersion]);
}
