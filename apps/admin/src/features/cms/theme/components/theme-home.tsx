import { format, type Locale as DateLocale } from "date-fns";
import { enUS, ja, ko, zhCN } from "date-fns/locale";
import { Copy, ExternalLink, Inbox, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@admin/common/ui/button";
import { cn } from "@admin/common/utils/style";
import { PageDialog } from "@admin/common/shell/page-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import { Input } from "@admin/common/ui/input";
import type { ThemeRow } from "../lib/theme";
import { ScaledSitePreview } from "./scaled-site-preview";
import { t, getLocale, intlLocale, type Locale } from "@admin/common/i18n";

type ThemeHomeProps = {
  host?: string;
  previewSrc: (theme?: ThemeRow) => string | undefined;
  published?: ThemeRow;
  publishedMissing?: boolean;
  drafts: readonly ThemeRow[];
  canEdit: boolean;
  canCopy: boolean;
  canPreview: boolean;
  pendingThemeId?: string | null;
  publishingThemeId?: string | null;
  onEdit: (theme: ThemeRow) => void;
  onPreview: (theme: ThemeRow) => void;
  onCopy: (theme: ThemeRow) => void;
  onPublish: (theme: ThemeRow) => void;
  onRemove: (theme: ThemeRow) => void;
  onRename: (theme: ThemeRow, name: string) => Promise<void>;
  onSync?: () => void;
  syncDisabled?: boolean;
  className?: string;
};

export function ThemeHome({
  host,
  previewSrc,
  published,
  publishedMissing = false,
  drafts,
  canEdit,
  canCopy,
  canPreview,
  pendingThemeId,
  publishingThemeId,
  onEdit,
  onPreview,
  onCopy,
  onPublish,
  onRemove,
  onRename,
  onSync,
  syncDisabled = false,
  className,
}: ThemeHomeProps) {
  const [renameTarget, setRenameTarget] = useState<ThemeRow>();
  const [renameValue, setRenameValue] = useState("");
  const renaming = Boolean(renameTarget) && pendingThemeId === renameTarget?.id;
  return (
    <div className={cn("flex w-full min-w-0 flex-col gap-10", className)}>
      <section className="relative isolate overflow-hidden rounded-2xl border bg-card shadow-sm">
        <ScaledSitePreview
          className="aspect-[4/3] w-full md:aspect-[12/5]"
          loading="eager"
          src={previewSrc(published)}
          title={published ? t("{name} preview", { name: themeName(published) }) : t("Storefront preview")}
        />
        <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-3 bg-black/75 px-4 py-3 text-white sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{host ?? t("No domain")}</p>
            <p className="truncate text-sm text-white/70">
              {published ? publishedSummary(published) : publishedMissing ? t("The published theme could not be found.") : t("No theme is published yet.")}
            </p>
          </div>
          {published ? (
            <div className="flex shrink-0 items-center gap-2">
              {canEdit ? (
                <Button
                  className="rounded-full bg-white text-black hover:bg-white/90"
                  disabled={pendingThemeId === published.id}
                  onClick={() => onEdit(published)}
                  size="sm"
                  type="button"
                >
                  {t("Edit theme")}</Button>
              ) : null}
              <ThemeActions
                canCopy={canCopy}
                canPreview={canPreview}
                canRemove={false}
                canRename={canEdit}
                onCopy={onCopy}
                onPreview={onPreview}
                onRemove={onRemove}
                onRename={openRename}
                pending={pendingThemeId === published.id}
                theme={published}
                tone="overlay"
              />
            </div>
          ) : null}
        </div>
      </section>

      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium">{t("Draft themes")}</h2>
          {onSync ? (
            <Button disabled={syncDisabled} onClick={onSync} size="sm" type="button" variant="default">
              {t("Sync")}</Button>
          ) : null}
        </div>
        <div className="overflow-hidden rounded-xl border bg-card">
          {drafts.length === 0 ? (
            <Empty className="mx-auto max-w-md border-0">
              <EmptyMedia variant="icon" className="bg-muted text-muted-foreground">
                <Inbox className="size-5" />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>{t("No draft themes")}</EmptyTitle>
                <EmptyDescription>{t("Unpublished themes appear here.")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            drafts.map((theme) => {
              const pending = pendingThemeId === theme.id;
              const publishing = publishingThemeId === theme.id;
              const savedAt = formatSavedAt(theme?.updatedAt);
              return (
                <div
                  className="flex flex-col gap-3 border-b px-4 py-3 last:border-b-0 sm:flex-row sm:items-center"
                  key={theme.id}
                >
                  <div className="w-full shrink-0 overflow-hidden rounded-md sm:w-36">
                    <ScaledSitePreview
                      className="aspect-video w-full"
                      src={previewSrc(theme)}
                      title={t("{name} preview", { name: themeName(theme) })}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{themeName(theme)}</p>
                    {savedAt ? (
                      <p className="text-sm text-muted-foreground">{t("Last saved {time}", { time: savedAt })}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {canEdit ? (
                      <Button
                        className="rounded-full"
                        disabled={pending}
                        onClick={() => onPublish(theme)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {publishing ? t("Publishing…") : t("Publish")}
                      </Button>
                    ) : null}
                    {canEdit ? (
                      <Button
                        className="rounded-full"
                        disabled={pending}
                        onClick={() => onEdit(theme)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t("Edit theme")}</Button>
                    ) : null}
                    <ThemeActions
                      canCopy={canCopy}
                      canPreview={canPreview}
                      canRemove={canEdit}
                      canRename={canEdit}
                      onCopy={onCopy}
                      onPreview={onPreview}
                      onRemove={onRemove}
                      onRename={openRename}
                      pending={pending}
                      theme={theme}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
      <PageDialog
        open={renameTarget !== undefined}
        agentClose={{ blocked: () => renaming ? "form_busy"
          : renameTarget && renameValue.trim() !== themeName(renameTarget) ? "unsaved_form_draft" : undefined }}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(undefined);
        }}
        title={t("Rename theme")}
        description={t("This name is only used in the theme library.")}
        footer={(
          <>
            <Button disabled={renaming} onClick={() => setRenameTarget(undefined)} type="button" variant="outline">
              {t("Cancel")}</Button>
            <Button disabled={renaming || renameValue.trim().length === 0} onClick={() => void submitRename()} type="button">
              {renaming ? t("Saving…") : t("Save")}
            </Button>
          </>
        )}
      >
        <Input
          aria-label={t("Theme name")}
          autoFocus
          maxLength={128}
          onChange={(event) => setRenameValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submitRename();
            }
          }}
          value={renameValue}
        />
      </PageDialog>
    </div>
  );

  function openRename(theme: ThemeRow) {
    setRenameValue(themeName(theme));
    setRenameTarget(theme);
  }

  async function submitRename() {
    if (!renameTarget || renaming) return;
    const name = renameValue.trim();
    if (!name || name === themeName(renameTarget)) {
      setRenameTarget(undefined);
      return;
    }
    try {
      await onRename(renameTarget, name);
      setRenameTarget(undefined);
    } catch {
      // The page reports the error.
    }
  }
}

function ThemeActions({
  theme,
  canCopy,
  canPreview,
  canRemove,
  canRename,
  pending,
  tone = "default",
  onCopy,
  onPreview,
  onRemove,
  onRename,
}: {
  theme: ThemeRow;
  canCopy: boolean;
  canPreview: boolean;
  canRemove: boolean;
  canRename: boolean;
  pending: boolean;
  tone?: "default" | "overlay";
  onCopy: (theme: ThemeRow) => void;
  onPreview: (theme: ThemeRow) => void;
  onRemove: (theme: ThemeRow) => void;
  onRename: (theme: ThemeRow) => void;
}) {
  if (!canCopy && !canPreview && !canRename && !canRemove) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className={tone === "overlay" ? "text-white hover:bg-white/15 hover:text-white" : undefined}
          disabled={pending}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <span className="sr-only">{t("Open theme actions")}</span>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canPreview ? (
          <DropdownMenuItem disabled={pending} onClick={() => onPreview(theme)}>
            <ExternalLink />
            {t("Preview")}</DropdownMenuItem>
        ) : null}
        {canCopy ? (
          <DropdownMenuItem disabled={pending} onClick={() => onCopy(theme)}>
            <Copy />
            {t("Copy")}</DropdownMenuItem>
        ) : null}
        {canRename ? (
          <DropdownMenuItem disabled={pending} onClick={() => onRename(theme)}>
            <Pencil />
            {t("Rename")}</DropdownMenuItem>
        ) : null}
        {canRemove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={pending} onClick={() => onRemove(theme)} variant="destructive">
              <Trash2 />
              {t("Remove")}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function themeName(theme: ThemeRow) {
  return typeof theme?.name === "string" && theme.name.trim() ? theme.name.trim() : t("Untitled theme");
}

function publishedSummary(theme: ThemeRow) {
  const savedAt = formatSavedAt(theme?.updatedAt);
  return savedAt
    ? t("{name} · Last saved {time}", { name: themeName(theme), time: savedAt })
    : themeName(theme);
}

const savedAtFormats: Partial<Record<Locale, { pattern: string; locale: DateLocale }>> = {
  en: { pattern: "MMM d, HH:mm", locale: enUS },
  zh: { pattern: "M\u6708d\u65e5 HH:mm", locale: zhCN },
  ja: { pattern: "M\u6708d\u65e5 HH:mm", locale: ja },
  ko: { pattern: "M\uc6d4 d\uc77c HH:mm", locale: ko },
};

function formatSavedAt(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const savedAtFormat = savedAtFormats[getLocale()];
  if (savedAtFormat) return format(date, savedAtFormat.pattern, { locale: savedAtFormat.locale });
  return new Intl.DateTimeFormat(intlLocale(), {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(date);
}
