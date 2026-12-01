import { useQuery } from "@tanstack/react-query";

import { buildManifestSiteFieldVariables } from "../lib/manifest";
import { listAllFieldDefinitions } from "../../field/lib/field-list";

export function useManifestTemplateVariables(siteId: string, enabled = true) {
  const active = enabled && Boolean(siteId);
  const definitions = useQuery({
    queryKey: ["cms", "manifest-template-variables", siteId],
    queryFn: () => listAllFieldDefinitions({ siteId, ownerType: "site", ownerId: siteId, status: "active" }),
    enabled: active,
  });

  return {
    siteFields: buildManifestSiteFieldVariables(definitions.data ?? []),
    isLoading: active && definitions.isPending,
    isError: definitions.isError && definitions.data === undefined,
  };
}
