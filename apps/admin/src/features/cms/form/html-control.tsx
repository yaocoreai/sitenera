import { useEditorPickerRequest, type CaptureEditorPicker } from "@admin/common/agent/editor-picker-request";
import { usePickerTarget } from "@admin/common/form/form-draft-source";
import type { PickerGuard } from "@admin/common/agent/picker";
import { useMemo, useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import type { TiptapEditorFile, TiptapEditorLink } from '@admin/common/editor/tiptap/types';
import { TiptapEditor } from '@admin/common/editor/tiptap/tiptap-editor';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from '@admin/common/ui/form';
import {
  EditorExpandButton,
  EditorExpandHost,
} from '@admin/common/form/editor-expand-sheet';
import { EditorSourceButton } from '@admin/common/form/editor-source-sheet';
import { CmsAssetSelectorSheet } from '@admin/features/cms/assets/components/cms-asset-selector-sheet';
import { cmsAssetBrowserUrl, cmsAssetStoredMarkup } from '@admin/features/cms/assets/lib/browser-url';
import {
  cmsEditorLinkLabel,
  collectEditorReferenceIds,
  createReferenceKey,
  editorAssetSelection,
  editorFileAssetType,
  editorReferenceFace,
  editorReferenceLinkAddress,
  formatAssetReference,
  isCmsEditorLinkReference,
  normalizeHtmlDocument,
  sameEditorReferences,
  sanitizeHtmlDocument,
  type CmsAssetType,
  type CmsEditorReference,
  type CmsResolvedEditorResource,
  type EditorReferenceFace,
  type EditorReferenceProjection,
} from './editor-document';
import { CmsLinkDialog } from './link-dialog';
import { selectEditorLinkReference, useEditorReferenceDraft } from './editor-reference-draft';
import { linkToDraft } from './link-editor-fields';
import { useCmsFormSiteId, useResolvedCmsAssets, useResolvedCmsLinks, useResolvedCmsModuleEntries } from './resource-context';
import type { CmsAssetResource } from "../assets/lib/asset";

type PendingAsset = { current?: PickerGuard; type: CmsAssetType; resolve: (value: TiptapEditorFile | null) => void };
type PendingLink = {
  current?: PickerGuard;
  resolve: (value: TiptapEditorLink | null) => void;
  referenceKey?: string;
  draft?: ReturnType<typeof linkToDraft>;
};

export function CmsHtmlControl<TValues extends FieldValues>({ fieldSchema, disabled }: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const siteId = useCmsFormSiteId();
  const capturePicker = usePickerTarget(methods.getValues, JSON.stringify([siteId, schema.name]), Boolean(siteId) && !disabled);
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  return (
    <FormFieldScope name={schema.name}>
      <CmsHtmlEditorField
        label={schema.label}
        description={fieldSchema.description}
        required={fieldSchema.required}
        disabled={Boolean(disabled)}
        height={typeof fieldSchema.props?.height === 'number' ? fieldSchema.props.height : 480}
        siteId={siteId}
        capturePicker={capturePicker}
        value={stored}
        onBlur={() => { void methods.trigger(schema.name); }}
        onChange={commit}
      />
    </FormFieldScope>
  );
}

function CmsHtmlEditorField({
  label,
  description,
  required,
  disabled,
  height,
  siteId,
  capturePicker,
  value,
  onBlur,
  onChange,
}: {
  label: string;
  description?: string;
  required?: boolean;
  disabled: boolean;
  height: number;
  siteId: string;
  capturePicker: CaptureEditorPicker;
  value: unknown;
  onBlur: () => void;
  onChange: (value: unknown, update?: { refresh: false }) => void;
}) {
  const produced = useRef<ReturnType<typeof sanitizeHtmlDocument> | undefined>(undefined);
  const document = useMemo(() => {
    if (produced.current && value === produced.current) return produced.current;
    return sanitizeHtmlDocument(normalizeHtmlDocument(value));
  }, [value]);
  const referenceDraft = useEditorReferenceDraft(value, produced.current, document.references);
  const lookedUp = collectEditorReferenceIds(document.references);
  const assets = useResolvedCmsAssets(lookedUp.assetIds);
  const moduleEntries = useResolvedCmsModuleEntries(lookedUp.moduleRefs);
  const links = useResolvedCmsLinks(lookedUp.linkIds);
  const sources = useMemo<EditorReferenceProjection>(() => ({
    assets: new Map(((assets.data ?? []) as CmsResolvedEditorResource[]).map((item) => [item.id, item])),
    moduleEntries: moduleEntries.data,
    links: links.data,
    hasAssetLinks: links.hasResult,
    hasModuleLinks: moduleEntries.hasResult,
  }), [assets.data, moduleEntries.data, moduleEntries.hasResult, links.data, links.hasResult]);
  const hydrated = useMemo(
    () => hydrateReferenceHtml(document.content, document.references, sources),
    [document.content, document.references, sources],
  );
  const shown = useRef({ value, html: hydrated, hydrated });
  if (shown.current.value !== value) shown.current = { value, html: hydrated, hydrated };
  else if (shown.current.hydrated !== hydrated) {
    shown.current.html = shown.current.html === shown.current.hydrated
      ? hydrated
      : hydrateReferenceHtml(shown.current.html, document.references, sources);
    shown.current.hydrated = hydrated;
  }
  const [expanded, setExpanded] = useState(false);
  const pickerIdentity = JSON.stringify([siteId, disabled, expanded]);
  const [pendingAsset, openAssetPicker] = useEditorPickerRequest<PendingAsset>(pickerIdentity, capturePicker);
  const [pendingLink, openLinkPicker] = useEditorPickerRequest<PendingLink>(pickerIdentity, capturePicker);
  const commitHtml = (html: string, forceEcho = false) => {
    const next = sanitizeHtmlDocument({
      content: cmsAssetStoredMarkup(html),
      references: referenceDraft.references,
    });
    produced.current = next;
    const echo = forceEcho || expanded || !sameEditorReferences(next.references, document.references);
    if (!echo) {
      shown.current.html = html;
      onChange(next, { refresh: false });
      return;
    }
    onChange(next);
  };
  const addReference = (reference: CmsEditorReference) => {
    referenceDraft.references = [...referenceDraft.references, reference];
  };
  const selectFile = (type: TiptapEditorFile['type'], current?: PickerGuard) =>
    new Promise<TiptapEditorFile | null>((resolve) =>
      openAssetPicker({ type: editorFileAssetType(type), resolve, current }),
    );
  const selectLink = (current?: TiptapEditorLink, isCurrent?: PickerGuard) =>
    new Promise<TiptapEditorLink | null>((resolve) => openLinkPicker({
      resolve,
      current: isCurrent,
      referenceKey: current?.referenceKey,
      draft: current ? pendingLinkDraft(current, referenceDraft.references) : undefined,
    }));
  const resourcePickers = <>
    {pendingAsset ? (
      <CmsAssetSelectorSheet
        open
        siteId={siteId}
        assetType={pendingAsset.type}
        pickerCurrent={pendingAsset.current}
        onOpenChange={(open) => {
          if (!open) {
            pendingAsset.resolve(null);
          }
        }}
        onSelect={(asset) => {
          const key = createReferenceKey(pendingAsset.type);
          addReference({
            key,
            reference: formatAssetReference(pendingAsset.type),
            id: asset.extensionId!,
          });
          pendingAsset.resolve({
            ...editorAssetSelection(pendingAsset.type, asset),
            url: assetUrl(asset),
            referenceKey: key,
            referenceType: pendingAsset.type,
          });
        }}
      />
    ) : null}
    {pendingLink ? (
      <CmsLinkDialog
        open
        siteId={siteId}
        initialDraft={pendingLink.draft}
        pickerCurrent={pendingLink.current}
        onOpenChange={(open) => {
          if (!open) {
            pendingLink.resolve(null);
          }
        }}
        onSelect={(link, presentation) => {
          const key = selectEditorLinkReference(referenceDraft, link, pendingLink.referenceKey);
          pendingLink.resolve({
            title: presentation?.title || cmsEditorLinkLabel(link),
            url: presentation?.href ? cmsAssetBrowserUrl(presentation.href) : '#',
            referenceKey: key,
            target: link.target,
          });
        }}
      />
    ) : null}
  </>;
  return (
    <FormItem>
      <FormFieldHeader
        label={label}
        required={required}
        description={description}
        trailing={
          <div className="flex items-center gap-1.5">
            <EditorSourceButton
              label={label}
              disabled={disabled}
              getHtml={() => hydrateReferenceHtml(shown.current.html, document.references, sources, false)}
              onChange={(html) =>
                commitHtml(html, true)
              }
            />
            <EditorExpandButton
              label={label}
              disabled={disabled}
              onClick={() => {
                if (produced.current && value !== produced.current) onChange(produced.current);
                setExpanded(true);
              }}
            />
          </div>
        }
      />
      <FormFieldBody>
        <EditorExpandHost
          open={expanded}
          onOpenChange={setExpanded}
          label={label}
          description={description}
          sheet={<>
            <TiptapEditor
              value={shown.current.html}
              disabled={disabled}
              fill
              onBlur={onBlur}
              selectFile={selectFile}
              selectLink={selectLink}
              onChange={(html) =>
                commitHtml(html)
              }
            />
            {resourcePickers}
          </>}
        >
          <TiptapEditor
            value={shown.current.html}
            disabled={disabled}
            height={height}
            onBlur={onBlur}
            selectFile={selectFile}
            selectLink={selectLink}
            onChange={(html) =>
              commitHtml(html)
            }
          />
        </EditorExpandHost>
        {!expanded && resourcePickers}
        <FormMessage />
      </FormFieldBody>
    </FormItem>
  );
}

function pendingLinkDraft(current: { url?: string; referenceKey?: string }, references: readonly CmsEditorReference[]) {
  const existing = references.find((item) => item.key === current.referenceKey && isCmsEditorLinkReference(item));
  if (!existing || !isCmsEditorLinkReference(existing)) return undefined;
  const draft = linkToDraft(existing.value);
  return { ...draft, href: current.url === '#' ? '' : current.url || draft.href };
}

function assetUrl(asset: CmsAssetResource) {
  const url = asset.delivery?.url;
  return url ? cmsAssetBrowserUrl(url) : '#';
}

const htmlReferenceLabels = {
  asset: (face: EditorReferenceFace) => face.label ?? face.asset?.name,
  module: (face: EditorReferenceFace) => face.label,
  "link-asset": (face: EditorReferenceFace) => face.label,
  "link-module": (face: EditorReferenceFace) => face.label,
  none: (face: EditorReferenceFace) => face.label,
} satisfies Record<EditorReferenceFace["role"], (face: EditorReferenceFace) => string | undefined>;

function hydrateReferenceHtml(
  html: string,
  references: readonly CmsEditorReference[],
  sources: EditorReferenceProjection,
  markUnavailable = true,
) {
  if (references.length === 0 || !html.includes("data-cms-ref")) return html;
  const byKey = new Map(references.map((reference) => [reference.key, reference]));
  return html.replace(
    /<([A-Za-z][A-Za-z0-9-]*)([^>]*\sdata-cms-ref=(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')[^>]*)>/g,
    (source, tag: string, attrs: string, doubleKey?: string, singleKey?: string) => {
      const reference = byKey.get(doubleKey ?? singleKey ?? '');
      if (!reference) return source;
      const face = editorReferenceFace(reference, sources);
      const asset = face.asset;
      const linkedAnchor = tag.toLowerCase() === 'a' && isCmsEditorLinkReference(reference);
      const address = linkedAnchor ? editorReferenceLinkAddress(face, sources) : face.href ?? asset?.url;
      const resolvedLabel = htmlReferenceLabels[face.role](face);
      let next = attrs;
      if (address) next = replaceHtmlAttribute(next, tag.toLowerCase() === 'a' ? 'href' : 'src', cmsAssetBrowserUrl(address));
      else if (linkedAnchor && address === '') {
        next = markUnavailable
          ? replaceHtmlAttribute(next, 'href', '')
          : next.replace(/\shref=(?:"[^"]*"|'[^']*')/i, '');
      }
      if (tag.toLowerCase() === 'img') {
        const alt = asset?.alt || resolvedLabel;
        if (alt) next = replaceHtmlAttribute(next, 'alt', alt);
      } else if (tag.toLowerCase() !== 'a' && resolvedLabel) next = replaceHtmlAttribute(next, 'aria-label', resolvedLabel);
      if (tag.toLowerCase() === 'a' && isCmsEditorLinkReference(reference)) {
        next = replaceHtmlAttribute(next, 'target', reference.value.target);
        next = face.blank
          ? replaceHtmlAttribute(next, 'rel', 'noopener noreferrer')
          : next.replace(/\srel=(?:"[^"]*"|'[^']*')/i, '');
      }
      return `<${tag}${next}>`;
    },
  );
}

function replaceHtmlAttribute(attributes: string, name: string, value: string) {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const pattern = new RegExp(`\\s${name}=(?:"[^"]*"|'[^']*')`, 'i');
  const attribute = ` ${name}="${escaped}"`;
  return pattern.test(attributes) ? attributes.replace(pattern, () => attribute) : attributes + attribute;
}
