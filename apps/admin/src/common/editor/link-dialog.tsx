import { useId, useState } from 'react';
import { Button } from '@admin/common/ui/button';
import { PageDialog } from '@admin/common/shell/page-dialog';
import { Input } from '@admin/common/ui/input';
import { Label } from '@admin/common/ui/label';
import { t } from '@admin/common/i18n';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@admin/common/ui/select';

export type EditorLinkDraft = {
  title: string;
  href: string;
  target: '_self' | '_blank';
};

export function EditorLinkDialog({
  open,
  initial,
  showTarget = true,
  validateHref,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  initial: EditorLinkDraft;
  showTarget?: boolean;
  validateHref?: (href: string) => boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (value: EditorLinkDraft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const titleId = useId();
  const hrefId = useId();
  const title = draft.title.trim();
  const href = draft.href.trim();
  const valid = Boolean(title && href && (validateHref?.(href) ?? true));

  return (
    <PageDialog
      open={open}
      agentClose={{ blocked: () => draft.title !== initial.title || draft.href !== initial.href || draft.target !== initial.target
        ? "unsaved_form_draft" : undefined }}
      onOpenChange={onOpenChange}
      title={initial.href ? t("Edit link") : t("Add link")}
      description={showTarget ? t("Set the link title, open target, and path URL.") : undefined}
      className="sm:max-w-xl"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button
            type="button"
            disabled={!valid}
            onClick={() => {
              if (!valid) return;
              onConfirm({ title, href, target: draft.target });
              onOpenChange(false);
            }}
          >
            {t("Confirm")}</Button>
        </>
      )}
    >
      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor={titleId} className="text-base font-medium">
            {t("Title")}<span className="ml-1 text-destructive">*</span>
          </Label>
          <Input
            id={titleId}
            value={draft.title}
            onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
            placeholder={t("Link title")}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={hrefId} className="text-base font-medium">
            {t("Path")}<span className="ml-1 text-destructive">*</span>
          </Label>
          <div className={showTarget ? "grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-3" : undefined}>
            {showTarget ? <Select
              value={draft.target}
              onValueChange={(target: EditorLinkDraft['target']) => setDraft((current) => ({ ...current, target }))}
            >
              <SelectTrigger className="w-full" aria-label={t("Open in")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="_self">{t("Same window")}</SelectItem>
                <SelectItem value="_blank">{t("New window")}</SelectItem>
              </SelectContent>
            </Select> : null}
            <Input
              id={hrefId}
              value={draft.href}
              onChange={(event) => setDraft((current) => ({ ...current, href: event.target.value }))}
              placeholder="/path"
            />
          </div>
        </div>
      </div>
    </PageDialog>
  );
}
