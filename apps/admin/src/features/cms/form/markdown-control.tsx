import { useEditorPickerRequest, type CaptureEditorPicker } from "@admin/common/agent/editor-picker-request";
import { usePickerTarget } from "@admin/common/form/form-draft-source";
import type { PickerGuard } from "@admin/common/agent/picker";
import { useMemo, useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import type { MarkdownAsset } from '@admin/common/editor/markdown/assets';
import { MarkdownEditor, type MarkdownEditorFileKind } from '@admin/common/editor/markdown/markdown-editor';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { EditorExpandButton, EditorExpandHost } from '@admin/common/form/editor-expand-sheet';
import { MarkdownSyntaxButton } from '@admin/common/editor/markdown/markdown-syntax-sheet';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from '@admin/common/ui/form';
import { CmsAssetSelectorSheet } from '../assets/components/cms-asset-selector-sheet';
import { cmsAssetBrowserUrl } from '../assets/lib/browser-url';
import {
  cmsEditorLinkLabel,
  collectEditorReferenceIds,
  createReferenceKey,
  editorAssetSelection,
  editorFileAssetType,
  editorReferenceFace,
  formatAssetReference,
  isCmsEditorLinkReference,
  markdownPreviewKind,
  normalizeMarkdownDocument,
  sameEditorReferences,
  sanitizeMarkdownDocument,
  type CmsAssetType,
  type CmsEditorReference,
  type CmsResolvedEditorResource,
  type EditorReferenceSources,
} from './editor-document';
import { useCmsFormSiteId, useResolvedCmsAssets, useResolvedCmsLinks, useResolvedCmsModuleEntries } from './resource-context';
import { selectEditorLinkReference, useEditorReferenceDraft } from './editor-reference-draft';
import { CmsLinkDialog } from './link-dialog';
import { linkToDraft, type CmsLinkDraft } from './link-editor-fields';

type PendingAsset = { current?: PickerGuard; type: CmsAssetType; resolve: (value: { name: string; referenceKey: string } | null) => void };
type PendingLink = {
  current?: PickerGuard;
  referenceKey?: string;
  draft?: CmsLinkDraft;
  resolve: (value: { title: string; referenceKey: string } | null) => void;
};
const emptyAssets = new Map();

export function CmsMarkdownControl<TValues extends FieldValues>({ fieldSchema, disabled }: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const siteId = useCmsFormSiteId();
  const capturePicker = usePickerTarget(methods.getValues, JSON.stringify([siteId, schema.name]), Boolean(siteId) && !disabled);
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  return (
    <FormFieldScope name={schema.name}>
      <CmsMarkdownEditorField
        label={schema.label}
        description={fieldSchema.description}
        required={fieldSchema.required}
        disabled={Boolean(disabled)}
        siteId={siteId}
        capturePicker={capturePicker}
        value={stored}
        onBlur={() => { void methods.trigger(schema.name); }}
        onChange={commit}
      />
    </FormFieldScope>
  );
}

function CmsMarkdownEditorField({
  label,
  description,
  required,
  disabled,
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
  siteId: string;
  capturePicker: CaptureEditorPicker;
  value: unknown;
  onBlur: () => void;
  onChange: (value: unknown, update?: { refresh: false }) => void;
}) {
  const produced = useRef<ReturnType<typeof sanitizeMarkdownDocument> | undefined>(undefined);
  const document = useMemo(() => {
    if (produced.current && value === produced.current) return produced.current;
    return sanitizeMarkdownDocument(normalizeMarkdownDocument(value));
  }, [value]);
  const referenceDraft = useEditorReferenceDraft(value, produced.current, document.references);
  const [expanded, setExpanded] = useState(false);
  const pickerIdentity = JSON.stringify([siteId, disabled, expanded]);
  const [pendingAsset, openAssetPicker] = useEditorPickerRequest<PendingAsset>(pickerIdentity, capturePicker);
  const [pendingLink, openLinkPicker] = useEditorPickerRequest<PendingLink>(pickerIdentity, capturePicker);
  const lookedUp = collectEditorReferenceIds(document.references);
  const assets = useResolvedCmsAssets(lookedUp.assetIds);
  const entries = useResolvedCmsModuleEntries(lookedUp.moduleRefs);
  const links = useResolvedCmsLinks(lookedUp.linkIds);
  const sources = useMemo(() => ({ assets: emptyAssets, moduleEntries: entries.data, links: links.data }), [entries.data, links.data]);
  const previewAssets = useMemo(() => {
    const resources = new Map(((assets.data ?? []) as CmsResolvedEditorResource[]).map((item) => [item.id, item]));
    return markdownPreviewAssets(document.references, resources, sources);
  }, [document.references, assets.data, sources]);
  const addReference = (reference: CmsEditorReference) => {
    referenceDraft.references = [...referenceDraft.references, reference];
  };
  const selectFile = (type: MarkdownEditorFileKind, current?: PickerGuard) =>
    new Promise<{ name: string; referenceKey: string } | null>((resolve) =>
      openAssetPicker({ type: editorFileAssetType(type), resolve, current }),
    );
  const selectLink = (referenceKey?: string, current?: PickerGuard) => new Promise<{ title: string; referenceKey: string } | null>((resolve) => {
    const previous = referenceDraft.references.find((item) => item.key === referenceKey);
    let draft: CmsLinkDraft | undefined;
    if (previous && isCmsEditorLinkReference(previous)) {
      const face = editorReferenceFace(previous, sources);
      draft = { ...linkToDraft(previous.value), href: face.href ?? '', title: face.label ?? '' };
    }
    openLinkPicker({ resolve, referenceKey, draft, current });
  });
  const shown = useRef({ value, text: document.content, quiet: false });
  if (shown.current.value !== value) shown.current = { value, text: document.content, quiet: false };
  else if (!shown.current.quiet) shown.current.text = document.content;
  const commit = (content: string) => {
    const next = sanitizeMarkdownDocument({ kind: 'markdown', content, references: referenceDraft.references });
    produced.current = next;
    const echo = expanded || !sameEditorReferences(next.references, document.references);
    if (!echo) {
      shown.current = { value, text: next.content, quiet: true };
      onChange(next, { refresh: false });
      return;
    }
    onChange(next);
  };
  const editor = (fill?: boolean) => (
    <MarkdownEditor
      value={shown.current.text}
      readOnly={disabled}
      minHeight={fill ? 640 : undefined}
      assets={previewAssets}
      selectFile={disabled ? undefined : selectFile}
      selectLink={disabled ? undefined : selectLink}
      onBlur={onBlur}
      onChange={commit}
    />
  );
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
          if (!asset.extensionId) {
            pendingAsset.resolve(null);
            return;
          }
          const key = createReferenceKey(pendingAsset.type);
          addReference({
            key,
            reference: formatAssetReference(pendingAsset.type),
            id: asset.extensionId,
          });
          pendingAsset.resolve({
            name: editorAssetSelection(pendingAsset.type, asset).name,
            referenceKey: key,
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
          const referenceKey = selectEditorLinkReference(referenceDraft, link, pendingLink.referenceKey);
          pendingLink.resolve({ title: presentation?.title || cmsEditorLinkLabel(link), referenceKey });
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
            <MarkdownSyntaxButton />
            <EditorExpandButton label={label} disabled={disabled} onClick={() => {
              if (produced.current && value !== produced.current) onChange(produced.current);
              setExpanded(true);
            }} />
          </div>
        }
      />
      <FormFieldBody>
        <EditorExpandHost open={expanded} onOpenChange={setExpanded} label={label} description={description} sheet={<>{editor(true)}{resourcePickers}</>}>
          {editor()}
        </EditorExpandHost>
        {!expanded && resourcePickers}
        <FormMessage />
      </FormFieldBody>
    </FormItem>
  );
}

function markdownPreviewAssets(references: readonly CmsEditorReference[], resources: ReadonlyMap<string, CmsResolvedEditorResource>, sources: EditorReferenceSources) {
  const assets = new Map<string, MarkdownAsset>();
  for (const reference of references) {
    if (isCmsEditorLinkReference(reference)) {
      const face = editorReferenceFace(reference, sources);
      if (face.href) assets.set(reference.key, { kind: 'link', url: cmsAssetBrowserUrl(face.href), ...(face.blank ? { target: '_blank' } : {}) });
      continue;
    }
    const resource = resources.get(reference.id);
    const kind = markdownPreviewKind(reference, resource?.type);
    if (!resource?.url || !kind) continue;
    assets.set(reference.key, {
      url: cmsAssetBrowserUrl(resource.url),
      kind,
      name: resource.name,
      ...(resource.alt ? { alt: resource.alt } : {}),
    });
  }
  return assets;
}
