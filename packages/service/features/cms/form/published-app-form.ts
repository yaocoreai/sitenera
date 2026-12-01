import { cmsResourceNames } from "../contract/resource-name.ts";
import { cmsInstalledResourceList } from "../type-registry.ts";

export function publishedAppForm() {
  const builtin = new Set<string>(cmsResourceNames);
  const columnResourceLabels = new Map<string, true>();
  for (const resource of cmsInstalledResourceList()) {
    if (builtin.has(resource.name)) continue;
    columnResourceLabels.set(resource.name, true);
  }
  return { columnResourceLabels };
}
