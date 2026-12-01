import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { profileApi, type AdminProfile } from "@admin/api/modules/profile";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Label } from "@admin/common/ui/label";
import { Switch } from "@admin/common/ui/switch";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { t, msg } from "@admin/common/i18n";

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

export function AccountOpsAccessSwitch({
  enabled,
  hint,
}: {
  enabled: boolean;
  hint?: string;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [revealed, setRevealed] = useState<string>();
  const saveMutation = useMutation({
    mutationFn: (next: boolean) => profileApi.ops({ enabled: next }),
    onSuccess: async (profile) => {
      queryClient.setQueryData(["access", "current-admin-profile"], profile);
      toast.success(profile.opsAccess ? t("OPS access allowed") : t("OPS access closed"));
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to update OPS access")));
    },
  });
  const generateMutation = useMutation({
    mutationFn: () => profileApi.opsKey(),
    onSuccess: (issued) => {
      const { opsKey, ...profile } = issued;
      queryClient.setQueryData(["access", "current-admin-profile"], profile satisfies AdminProfile);
      setRevealed(opsKey);
      setOpen(true);
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to generate OPS key")));
    },
  });
  const checked = saveMutation.isPending ? saveMutation.variables : enabled;

  async function copyKey() {
    if (!revealed) return;
    try {
      await copyTextToClipboard(revealed);
      toast.success(t("OPS key copied"));
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Could not copy the OPS key")));
    }
  }

  return (
    <div className="grid gap-6">
      <div className="flex items-start justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          <Label className="text-base" htmlFor="account-ops-access">{t("Allow OPS access")}</Label>
          <p id="account-ops-access-description" className="text-sm text-muted-foreground">
            {t("The remote bridge for this site stays closed while this is off.")}</p>
        </div>
        <Switch
          id="account-ops-access"
          aria-describedby="account-ops-access-description"
          checked={checked}
          disabled={saveMutation.isPending}
          onCheckedChange={(value) => {
            saveMutation.mutate(value);
          }}
        />
      </div>
      <div className="grid gap-3">
        <div className="grid min-w-0 gap-1">
          <Label className="text-base">{t("OPS key")}</Label>
          <p id="account-ops-key-description" className="text-sm text-muted-foreground">
            {hint
              ? t("Generating a new key replaces this one. The full key is shown only once.")
              : t("Generate a key and copy it into OPS_KEY. It is shown only once.")}
          </p>
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className={hint ? "min-w-0 truncate font-mono text-sm" : "min-w-0 text-sm text-muted-foreground"}>
            {hint ?? t("No OPS key")}
          </p>
          <Button
            aria-describedby="account-ops-key-description"
            type="button"
            variant="outline"
            size="sm"
            disabled={generateMutation.isPending}
            onClick={() => {
              generateMutation.mutate();
            }}
          >
            {hint ? t("Generate new key") : t("Generate")}
          </Button>
        </div>
      </div>
      <PageDialog
        agentClose={false}
        description={t("Copy this key into OPS_KEY. It is shown only this once. The previous key stops working.")}
        footer={
          <>
            <Button
              onClick={() => {
                setOpen(false);
                setRevealed(undefined);
              }}
              type="button"
              variant="outline"
            >
              {t("Close")}</Button>
            <Button onClick={() => void copyKey()} type="button">
              {t("Copy")}</Button>
          </>
        }
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setRevealed(undefined);
        }}
        open={open}
        title={t("OPS key")}
      >
        {revealed ? <p className="break-all font-mono text-sm">{revealed}</p> : null}
      </PageDialog>
    </div>
  );
}
