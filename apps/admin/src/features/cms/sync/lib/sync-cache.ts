import type { QueryClient } from "@tanstack/react-query";
import { forgetSiteModules, siteModulesQueryPrefix } from "../../modules/lib/site-modules";

const syncEventKey = "sitenera:theme-synced";

export async function refreshAfterThemeSync(client: QueryClient, siteId: string) {
  const configuration = [
    siteModulesQueryPrefix(siteId),
    ["cms-module-entry-option-schema"],
    ["cms", "field"],
    ["cms", "site-template-options", siteId],
    ["cms", "themes", siteId],
  ];
  forgetSiteModules(siteId);
  await Promise.all(configuration.map((queryKey) => client.cancelQueries({ queryKey })));
  await Promise.all(configuration.map((queryKey) => client.invalidateQueries({ queryKey })));
  await client.invalidateQueries({ queryKey: ["cms-module-entry-options"] });
}

export function notifyThemeSync(siteId: string) {
  try {
    window.localStorage.setItem(syncEventKey, JSON.stringify({ siteId, changeId: crypto.randomUUID() }));
  } catch {
    // Tabs without storage access still refresh the tab that completed synchronization.
  }
}

export function listenForThemeSync(client: QueryClient, siteId: string) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== syncEventKey || !event.newValue) return;
    let changedSite: unknown;
    try {
      changedSite = JSON.parse(event.newValue)?.siteId;
    } catch {
      return;
    }
    if (changedSite === siteId) void refreshAfterThemeSync(client, siteId);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
