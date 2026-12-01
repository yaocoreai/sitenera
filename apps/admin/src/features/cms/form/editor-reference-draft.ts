import { useRef } from 'react';
import {
  createReferenceKey,
  isCmsEditorLinkReference,
  type CmsEditorLink,
  type CmsEditorReference,
} from './editor-document';

export function useEditorReferenceDraft(value: unknown, localValue: unknown, references: CmsEditorReference[]) {
  const draft = useRef({ value, references });
  if (draft.current.value !== value) {
    draft.current.value = value;
    if (value !== localValue) draft.current.references = references;
  }
  return draft.current;
}

export function selectEditorLinkReference(draft: { references: CmsEditorReference[] }, link: CmsEditorLink, previousKey?: string) {
  const previous = draft.references.find((item) => item.key === previousKey);
  if (previous && isCmsEditorLinkReference(previous)) {
    const current = previous.value;
    if (current.reference === link.reference && current.id === link.id && current.target === link.target) return previous.key;
  }
  const key = createReferenceKey('link');
  draft.references = [...draft.references, { key, type: 'link', value: link }];
  return key;
}
