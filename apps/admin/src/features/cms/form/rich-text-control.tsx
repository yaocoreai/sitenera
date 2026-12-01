import { useEditorPickerRequest, type CaptureEditorPicker } from "@admin/common/agent/editor-picker-request";
import { usePickerTarget } from "@admin/common/form/form-draft-source";
import type { PickerGuard } from "@admin/common/agent/picker";
import { useMemo, useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import { acceptRichTextChanges, htmlToRichText, RichTextEditor, richTextToHtml, type RichTextNode } from '@admin/common/editor/rich-text';
import type { TiptapEditorFile, TiptapEditorLink } from '@admin/common/editor/tiptap/types';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from '@admin/common/ui/form';
import {
  EditorExpandButton,
  EditorExpandHost,
} from '@admin/common/form/editor-expand-sheet';
import { EditorSourceButton } from '@admin/common/form/editor-source-sheet';
import { CmsAssetSelectorSheet } from '../assets/components/cms-asset-selector-sheet';
import { cmsAssetBrowserUrl, cmsAssetStoredUrl } from '../assets/lib/browser-url';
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
  mapRichInlines,
  normalizeRichTextDocument,
  prepareRichTextDocument,
  sameEditorReferences,
  sanitizeRichTextDocument,
  type CmsAssetType,
  type CmsEditorDocument,
  type CmsEditorReference,
  type CmsResolvedEditorResource,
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

function pendingLinkDraft(current: { url?: string; referenceKey?: string }, references: readonly CmsEditorReference[]) {
  const existing = references.find((item) => item.key === current.referenceKey && isCmsEditorLinkReference(item));
  if (!existing || !isCmsEditorLinkReference(existing)) return undefined;
  const draft = linkToDraft(existing.value);
  return { ...draft, href: current.url === '#' ? '' : current.url || draft.href };
}

export function CmsRichTextControl<TValues extends FieldValues>({ fieldSchema, disabled }: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const siteId = useCmsFormSiteId();
  const capturePicker = usePickerTarget(methods.getValues, JSON.stringify([siteId, schema.name]), Boolean(siteId) && !disabled);
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  return (
    <FormFieldScope name={schema.name}>
      <CmsRichTextEditorField
        label={schema.label}
        description={fieldSchema.description}
        required={fieldSchema.required}
        disabled={Boolean(disabled)}
        height={typeof fieldSchema.props?.height === 'number' ? fieldSchema.props.height : 420}
        siteId={siteId}
        capturePicker={capturePicker}
        value={stored}
        onBlur={() => { void methods.trigger(schema.name); }}
        onChange={commit}
      />
    </FormFieldScope>
  );
}

function CmsRichTextEditorField({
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
  const produced = useRef<CmsEditorDocument<readonly RichTextNode[]> | undefined>(undefined);
  const document = useMemo(() => {
    if (produced.current && value === produced.current) return produced.current;
    return sanitizeRichTextDocument(normalizeRichTextDocument(value));
  }, [value]);
  const referenceDraft = useEditorReferenceDraft(value, produced.current, document.references);
  const [expanded, setExpanded] = useState(false);
  const pickerIdentity = JSON.stringify([siteId, disabled, expanded]);
  const [pendingAsset, openAssetPicker] = useEditorPickerRequest<PendingAsset>(pickerIdentity, capturePicker);
  const [pendingLink, openLinkPicker] = useEditorPickerRequest<PendingLink>(pickerIdentity, capturePicker);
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
    () => hydrateRichText(document.content, document.references, sources),
    [document, sources],
  );
  const shown = useRef<{ value: unknown; nodes: readonly RichTextNode[]; quiet: boolean }>({ value, nodes: hydrated, quiet: false });
  if (shown.current.value !== value) shown.current = { value, nodes: hydrated, quiet: false };
  else if (shown.current.quiet && produced.current) {
    shown.current.nodes = hydrateRichText(produced.current.content, produced.current.references, sources);
  } else shown.current.nodes = hydrated;
  const publish = (nodes: readonly RichTextNode[], forceEcho = false) => {
    const next = prepareRichTextDocument({ content: nodes, references: referenceDraft.references }, cmsAssetStoredUrl);
    produced.current = next;
    const echo = forceEcho || expanded || !sameEditorReferences(next.references, document.references);
    if (!echo) {
      shown.current = { value, nodes, quiet: true };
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
              getHtml={() => richTextToHtml(hydrateRichText(shown.current.nodes, document.references, sources))}
              onChange={(html) => {
                try {
                  const parsed = htmlToRichText(html);
                  const accepted = acceptRichTextChanges(shown.current.nodes, parsed);
                  publish(accepted, true);
                  return JSON.stringify(parsed) === JSON.stringify(accepted) ? undefined : richTextToHtml(accepted);
                } catch {
                  return richTextToHtml(shown.current.nodes);
                }
              }}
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
            <RichTextEditor
              value={shown.current.nodes}
              disabled={disabled}
              fill
              selectFile={selectFile}
              selectLink={selectLink}
              onBlur={onBlur}
              onChange={publish}
            />
            {resourcePickers}
          </>}
        >
          <RichTextEditor
            value={shown.current.nodes}
            disabled={disabled}
            height={height}
            selectFile={selectFile}
            selectLink={selectLink}
            onBlur={onBlur}
            onChange={publish}
          />
        </EditorExpandHost>
        {!expanded && resourcePickers}
        <FormMessage />
      </FormFieldBody>
    </FormItem>
  );
}

function assetUrl(asset: CmsAssetResource) {
  const url = asset.delivery?.url;
  return url ? cmsAssetBrowserUrl(url) : '#';
}

function hydrateRichText(
  nodes: readonly RichTextNode[],
  references: readonly CmsEditorReference[],
  sources: EditorReferenceProjection,
): RichTextNode[] {
  if (references.length === 0) return nodes as RichTextNode[];
  const byKey = new Map(references.map((reference) => [reference.key, reference]));
  const hydrateNode = (node: RichTextNode): RichTextNode => {
    const reference = typeof node.props?.referenceKey === 'string' ? byKey.get(node.props.referenceKey) : undefined;
    const face = reference ? editorReferenceFace(reference, sources) : undefined;
    const resource = face?.asset;
    const content = mapRichInlines(node.content, (inline) => {
      if (inline.type !== 'link' || typeof inline.referenceKey !== 'string') return inline;
      const linkReference = byKey.get(inline.referenceKey);
      if (!linkReference) return inline;
      const linkFace = editorReferenceFace(linkReference, sources);
      const address = editorReferenceLinkAddress(linkFace, sources);
      const href = address ? cmsAssetBrowserUrl(address) : address;
      const entry = linkFace.role === "link-module" ? linkFace.moduleEntry : undefined;
      const target = linkFace.blank ? "_blank" as const : undefined;
      return href !== undefined || target ? { ...inline, ...(href !== undefined ? { href } : {}), ...(target ? { target } : {}), ...(entry ? { resource: entry } : {}) } : inline;
    }, hydrateNode);
    const children = node.children ? reuseRichNodes(node.children, hydrateNode) : undefined;
    if (!resource && content === node.content && children === node.children) return node;
    return {
      ...node,
      ...(resource
        ? {
            props: {
              ...node.props,
              url: cmsAssetBrowserUrl(resource.url),
              name: resource.name,
              ...(resource.alt ? { assetAlt: resource.alt } : {}),
              ...(resource.provider ? { provider: resource.provider } : {}),
            },
          }
        : {}),
      ...(content !== undefined ? { content } : {}),
      ...(children ? { children } : {}),
    };
  };
  return reuseRichNodes(nodes, hydrateNode);
}

function reuseRichNodes(nodes: readonly RichTextNode[], map: (node: RichTextNode) => RichTextNode): RichTextNode[] {
  let changed = false;
  const next = nodes.map((node) => {
    const mapped = map(node);
    if (mapped !== node) changed = true;
    return mapped;
  });
  return changed ? next : nodes as RichTextNode[];
}
