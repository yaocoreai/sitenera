import { canonicalPolicyPublishes } from "../../contract/canonical-policy.ts";
import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { cmsApi } from "@admin/api/modules/cms";
import type { CmsMerchantTemplate } from "@admin/api/modules/cms-merchant";
import type { CmsSite } from "@admin/api/modules/cms-site";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Label } from "@admin/common/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@admin/common/ui/select";
import { merchantFeedHref, merchantLocales, toErrorMessage } from "../lib/merchant";

export function MerchantDownloadDialog({
  open,
  onOpenChange,
  site,
  template,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  site: CmsSite;
  template?: CmsMerchantTemplate;
}) {
  const domains = useMemo(
    () => site.domains.filter((domain) => canonicalPolicyPublishes(domain.canonicalPolicy)),
    [site.domains],
  );
  const [domainId, setDomainId] = useState(domains[0]?.id ?? "");
  const domain = domains.find((item) => item.id === domainId) ?? domains[0];
  const locales = useMemo(() => merchantLocales(site, domain), [domain, site]);
  const [locale, setLocale] = useState(locales[0] ?? "");
  useEffect(() => {
    if (!open) return;
    setDomainId(domains[0]?.id ?? "");
  }, [domains, open]);
  useEffect(() => {
    if (!locales.includes(locale)) setLocale(locales[0] ?? "");
  }, [locale, locales]);
  const href = template && domain && locale ? merchantFeedHref(domain.host, template.path, locale, domain, site) : "";
  const mutation = useMutation({
    mutationFn: async () => {
      if (!template || !domain || !locale) throw new Error(msg("Select a domain and language"));
      return cmsApi.merchant.export({ moduleId: template.moduleId, domainId: domain.id, locale });
    },
    onSuccess: ({ filename, body }) => {
      const url = URL.createObjectURL(new Blob([body], { type: "application/xml" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(t("Merchant feed downloaded"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to download merchant feed"))),
  });

  return (
    <PageDialog
      open={open} onOpenChange={onOpenChange}
      title={t("Download merchant feed")}
      description={t("The file uses the selected domain and language. Submit that public URL to Google Merchant Center.")}
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
          <Button type="button" disabled={!href || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending ? t("Downloading...") : t("Download")}
          </Button>
        </>
      )}
    >
      {domains.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Add an independent domain before downloading a feed.")}</p>
      ) : (
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label>{t("Domain")}</Label>
            <Select value={domain?.id ?? ""} onValueChange={setDomainId}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {domains.map((item) => (
                  <SelectItem key={item.id} value={item.id}>{item.host}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>{t("Language")}</Label>
            <Select value={locale} onValueChange={setLocale}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {locales.map((item) => (
                  <SelectItem key={item} value={item}>{item}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {href ? <p className="break-all text-sm text-muted-foreground">{href}</p> : null}
        </div>
      )}
    </PageDialog>
  );
}
