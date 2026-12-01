import { useComponentAgent } from "@admin/common/agent/components";
import type { PickerGuard } from "@admin/common/agent/picker";
import { defineClosingPageAction, definePageAction, type PageActionResult, type PageAgent } from "@admin/common/agent/runtime";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { z } from "zod";
import { t, msg } from "@admin/common/i18n";
import { useEffect, useMemo, useState } from "react";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Label } from "@admin/common/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";
import { cmsLinkTargets, type CmsLinkTarget } from "../contract/link.ts";
import type { CmsEditorLink } from "./editor-document";

const linkTargetLabels = {
  _self: "Same window",
  _blank: "New window",
} satisfies Record<CmsLinkTarget, string>;
import {
  CmsLinkEditorFields,
  draftToLink,
  isLinkDraftValid,
  linkToDraft,
  type CmsLinkDraft,
} from "./link-editor-fields";

/** CMS link editor Dialog for Setting fields and rich/html editors. */
export function CmsLinkDialog({
  initialDraft,
  initialValue,
  lockedType,
  targetOnly = false,
  pickerCurrent,
  readBackControl,
  onOpenChange,
  onSelect,
  open,
  siteId,
  title,
  description,
}: {
  initialDraft?: CmsLinkDraft;
  initialValue?: CmsEditorLink;
  /** When set, kind is fixed and the type select is hidden. */
  lockedType?: CmsLinkDraft["type"];
  targetOnly?: boolean;
  pickerCurrent?: PickerGuard;
  readBackControl?: () => PageActionResult["readBackControl"];
  onOpenChange: (open: boolean) => void;
  onSelect: (value: CmsEditorLink, presentation?: { title: string; href: string }) => boolean | void;
  open: boolean;
  siteId: string;
  title?: string;
  description?: string;
}) {
  const [draft, setDraft] = useState<CmsLinkDraft>(() =>
    createInitialDraft(initialDraft, initialValue, lockedType),
  );
  const [selectorOpen, setSelectorOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setSelectorOpen(false);
      return;
    }
    setDraft(createInitialDraft(initialDraft, initialValue, lockedType));
  }, [open, initialDraft, initialValue, lockedType]);

  const valid = isLinkDraftValid(draft);
  const selectionKey = JSON.stringify([siteId, draft.type, draft.target, draft.reference, draft.entryId, draft.assetId, draft.linkId, lockedType, targetOnly]);
  const selectionRevision = useMemo(() => crypto.randomUUID(), [selectionKey]);
  const showTypeSelect = lockedType === undefined;
  const resolvedTitle =
    title ??
    (initialValue || initialDraft ? msg("Edit CMS Link") : msg("Add CMS Link"));
  const resolvedDescription =
    description ??
    (draft.type === "link"
      ? msg("Pick an asset. The field stores that asset's reference.")
      : msg("Choose where this link opens."));

  const apply = () => {
    if (selectorOpen || pickerCurrent?.() === false) return false;
    const link = draftToLink(draft);
    if (!link) return false;
    if (onSelect(link, draft.href ? { title: draft.title || "Link", href: draft.href } : undefined) === false) return false;
    onOpenChange(false);
    return true;
  };

  return (
    <PageDialog
      open={open}
      agentClose={{ blocked: () => !sameFormObjectDraftValue(draft, createInitialDraft(initialDraft, initialValue, lockedType))
        ? "unsaved_form_draft" : undefined }}
      onOpenChange={(next) => {
        if (!next && selectorOpen) return;
        if (!next) setSelectorOpen(false);
        onOpenChange(next);
      }}
      title={resolvedTitle}
      description={resolvedDescription}
      className="sm:max-w-xl"
      onPointerDownOutside={(event) => {
        if (selectorOpen) event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (selectorOpen) event.preventDefault();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("Cancel")}</Button>
          <Button
            type="button"
            disabled={!valid || selectorOpen}
            onClick={() => { apply(); }}
          >
            {t("Confirm")}</Button>
        </>
      }
    >
      <LinkDialogAgent draft={draft} selectionRevision={selectionRevision} lockedType={lockedType} targetOnly={targetOnly} valid={valid}
        setDraft={setDraft} apply={apply} readBackControl={readBackControl} cancel={() => onOpenChange(false)} />
      <div className="grid gap-4">
        <Select
          value={draft.target}
          onValueChange={(target: CmsEditorLink["target"]) =>
            setDraft((current) => ({ ...current, target }))
          }
        >
          <SelectTrigger className="w-full" aria-label={t("Open in")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {cmsLinkTargets.map((target) => (
              <SelectItem key={target} value={target}>{t(linkTargetLabels[target])}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {targetOnly ? null : (
          <>
            {showTypeSelect ? (
              <div className="grid gap-2">
                <Label className="text-base font-medium">{t("Link type")}</Label>
                <Select
                  value={draft.type}
                  onValueChange={(type: CmsLinkDraft["type"]) =>
                    setDraft((current) => ({ ...linkToDraft(undefined, type), target: current.target }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="link">{t("Custom link")}</SelectItem>
                    <SelectItem value="module">{t("Module entry")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <CmsLinkEditorFields
              value={draft}
              onChange={setDraft}
              siteId={siteId}
              onSelectorOpenChange={setSelectorOpen}
              pickerCurrent={pickerCurrent}
              selectionRevision={selectionRevision}
            />
          </>
        )}
      </div>
    </PageDialog>
  );
}

function LinkDialogAgent({ draft, selectionRevision, lockedType, targetOnly, valid, setDraft, apply, readBackControl, cancel }: {
  draft: CmsLinkDraft; selectionRevision: string; lockedType?: CmsLinkDraft["type"]; targetOnly: boolean; valid: boolean;
  setDraft: (draft: CmsLinkDraft) => void; apply: () => boolean; cancel: () => void;
  readBackControl?: () => PageActionResult["readBackControl"];
}) {
  const noArgs = z.strictObject({});
  const revision = z.strictObject({ selectionRevision: z.uuid() });
  useComponentAgent("picker", () => {
    const context = { resourceKind: "link", type: draft.type, target: draft.target, targetOnly,
      resourceId: draft.type === "module" ? draft.entryId : draft.assetId || draft.linkId, valid, selectionRevision };
    const actions: Record<string, PageAgent["actions"][string]> = {
      inspect: definePageAction({
        readOnly: true, description: "Read the current link draft and whether it can be applied.",
        input: noArgs, run: () => ({ status: "ok", output: context }),
      }),
      setTarget: definePageAction({
        interfaceOnly: true, description: "Set how the link opens without saving the parent draft.",
        input: revision.extend({ target: z.enum(cmsLinkTargets) }),
        run: ({ target, selectionRevision: observed }) => {
          if (observed !== selectionRevision) return { status: "unavailable" };
          setDraft({ ...draft, target });
          return { status: "ok" };
        },
      }),
      cancel: defineClosingPageAction({
        description: "Discard this link draft and return to its caller.",
        input: noArgs, run: () => { cancel(); return { status: "ok" }; },
      }),
    };
    if (!lockedType && !targetOnly) actions.setLinkType = definePageAction({
      interfaceOnly: true, description: "Switch the link draft between a site link and a module entry.",
      input: revision.extend({ type: z.enum(["link", "module"]) }),
      run: ({ type, selectionRevision: observed }) => {
        if (observed !== selectionRevision) return { status: "unavailable" };
        if (type !== draft.type) setDraft({ ...linkToDraft(undefined, type), target: draft.target });
        return { status: "ok" };
      },
    });
    if (valid) actions.applySelection = defineClosingPageAction({
      description: "Apply this link to its caller and close this dialog.",
      input: revision,
      run: ({ selectionRevision: observed }) => observed === selectionRevision && apply()
        ? { status: "ok", ...(readBackControl ? { readBackControl: readBackControl() } : {}) }
        : { status: "unavailable" },
    });
    return { context, actions };
  });
  return null;
}

function createInitialDraft(
  initialDraft: CmsLinkDraft | undefined,
  initialValue: CmsEditorLink | undefined,
  lockedType: CmsLinkDraft["type"] | undefined,
): CmsLinkDraft {
  if (initialDraft) {
    return lockedType ? { ...initialDraft, type: lockedType } : initialDraft;
  }
  return lockedType ? linkToDraft(initialValue, lockedType) : linkToDraft(initialValue);
}
