import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import type { CmsConsent, CmsSite } from "@admin/api/modules/cms-site";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { t, msg } from "@admin/common/i18n";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { Label } from "@admin/common/ui/label";
import { cmsApi } from "@admin/api/modules/cms";
import { ConsentPolicyForm } from "../components/consent-policy-form";
import { cmsConsentQueryKey, consentWithNextVersion, CONSENT_MENU_NODE_KEY, CONSENT_UPDATE_ACTION, toErrorMessage } from "../lib/consent";

export default function ConsentSettings({ site }: { site: CmsSite }) {
  const { canAccessAction } = useAccess();
  const canUpdate = canAccessAction(CONSENT_UPDATE_ACTION).allowed;

  return (
    <AccessPageGuard nodeKey={CONSENT_MENU_NODE_KEY}>
      <ConsentSettingsEditor site={site} canUpdate={canUpdate} />
    </AccessPageGuard>
  );
}

function ConsentSettingsEditor({
  site,
  canUpdate,
}: {
  site: CmsSite;
  canUpdate: boolean;
}) {
  const consentQuery = useQuery({
    queryKey: cmsConsentQueryKey(site.id),
    queryFn: () => cmsApi.consent.read({ siteId: site.id }),
  });
  const record = consentQuery.data;
  if (!record) {
    if (consentQuery.isError) {
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Consent could not be loaded")}</AlertTitle>
          <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
        </Alert>
      );
    }
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading consent...")}</p>;
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <p className="text-sm text-muted-foreground">{t("Consent stays on. Link the policy pages and set how long the choice is kept.")}</p>
      {record.consent ? (
        <ConsentVersionControl
          siteId={site.id}
          consent={record.consent}
          revision={record.revision}
          canUpdate={canUpdate}
        />
      ) : null}
      <ConsentPolicyForm site={site} consent={record.consent} consentRevision={record.revision} canUpdate={canUpdate} />
    </div>
  );
}

function ConsentVersionControl({
  siteId,
  consent,
  revision,
  canUpdate,
}: {
  siteId: string;
  consent: CmsConsent;
  revision: number | null;
  canUpdate: boolean;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => cmsApi.consent.update({
      siteId,
      ...(revision == null ? {} : { expectedRevision: revision }),
      consent: consentWithNextVersion(consent),
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: cmsConsentQueryKey(siteId) });
      toast.success(t("Consent version updated"));
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to update consent version")));
    },
  });
  return (
    <div className="grid min-w-0 gap-2">
      <Label className="text-base" htmlFor="consent-version">{t("Version")}</Label>
      <div className="flex min-w-0 items-center gap-2">
        <Input id="consent-version" value={String(consent.version)} disabled readOnly />
        {canUpdate ? (
          <Button type="button" variant="outline" className="shrink-0" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending ? t("Updating...") : t("Update version")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
