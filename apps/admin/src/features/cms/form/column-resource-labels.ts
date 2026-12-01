import type { QueryClient } from "@tanstack/react-query";

import { publishedAppForm } from "./published-app-form";

export type CmsColumnResourceLabel = {
  label: string;
  detail?: string;
};

export type CmsColumnResourceLabels = {
  resource: string;
  resolve(client: QueryClient, siteId: string, ids: readonly string[]): Promise<ReadonlyMap<string, CmsColumnResourceLabel>>;
};

export async function resolveCmsColumnResourceLabels(
  client: QueryClient,
  siteId: string,
  idsByResource: Readonly<Record<string, readonly string[]>>,
) {
  const resolved = new Map<string, ReadonlyMap<string, CmsColumnResourceLabel>>();
  const columnResourceLabels = publishedAppForm().columnResourceLabels;
  for (const [resource, ids] of Object.entries(idsByResource)) {
    const entry = columnResourceLabels.get(resource);
    if (!entry || ids.length === 0) continue;
    resolved.set(resource, await entry.resolve(client, siteId, ids));
  }
  return resolved;
}
