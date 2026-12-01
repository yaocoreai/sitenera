import { useQuery } from "@tanstack/react-query";

import { AccessPageGuard, useAccess } from "@admin/common/access";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import type { ManifestSiteRow } from "../lib/manifest";
import { ManifestForm } from "../components/manifest-form";
import {
  MANIFEST_CREATE_ACTION,
  MANIFEST_MENU_NODE_KEY,
  MANIFEST_UPDATE_ACTION,
} from "../lib/manifest";
import { cmsApi } from "@admin/api/modules/cms";
import { t } from "@admin/common/i18n";

export default function ManifestSettings({ site }: { site: ManifestSiteRow }) {
  const { canAccessAction } = useAccess();
  const canCreate = canAccessAction(MANIFEST_CREATE_ACTION).allowed;
  const canUpdate = canAccessAction(MANIFEST_UPDATE_ACTION).allowed;
  const siteId = site.id;
  const manifestsQuery = useQuery({
    queryKey: ["cms", "manifests", siteId],
    queryFn: () => cmsApi.manifest.list({ siteId }),
  });
  const manifest = manifestsQuery.data?.find(item => item.domainId == null);
  return (
    <AccessPageGuard nodeKey={MANIFEST_MENU_NODE_KEY}>
      {manifestsQuery.isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading manifest...")}</p>
      ) : manifestsQuery.isError && !manifestsQuery.data ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Manifest could not be loaded")}</AlertTitle>
          <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
        </Alert>
      ) : !manifest && !canCreate ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("You do not have permission to create the manifest.")}</p>
      ) : (
        <ManifestForm site={site} manifest={manifest} canUpdate={canUpdate} />
      )}
    </AccessPageGuard>
  );
}
