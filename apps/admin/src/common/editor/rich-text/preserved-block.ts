import { Node } from '@tiptap/core';
import { cmsReferenceElement } from '@admin/common/editor/tiptap/reference-element';
import { msg } from "@admin/common/i18n";

export const PreservedRichTextBlock = Node.create({
  name: 'siteneraPreservedBlock',
  group: 'block',
  atom: true,
  selectable: true,
  priority: 1000,
  addAttributes() {
    return {
      value: { default: '{}', parseHTML: (element) => element.getAttribute('data-value') ?? '{}' },
      label: { default: msg('RichText block') },
    };
  },
  parseHTML() {
    return [{ tag: '[data-sitenera-rich-text-block]' }];
  },
  renderHTML({ HTMLAttributes }) {
    const block = parseBlock(HTMLAttributes.value);
    const url = typeof block?.props?.url === 'string' ? block.props.url : '';
    const kind = block?.type ?? '';
    const label = typeof block?.props?.name === 'string' ? block.props.name : String(HTMLAttributes.label ?? '');
    if (url && (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'file')) {
      const [tag, attributes, ...children] = cmsReferenceElement(kind, url, label);
      return [tag, { ...attributes, 'data-sitenera-rich-text-block': '', 'data-value': HTMLAttributes.value }, ...children];
    }
    return ['div', {
      'data-sitenera-rich-text-block': '',
      'data-value': HTMLAttributes.value,
      class: 'rounded border border-dashed p-3 text-sm text-muted-foreground',
    }, String(HTMLAttributes.label)];
  },
});

function parseBlock(value: unknown): { type?: string; props?: Record<string, unknown> } | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return parsed as { type?: string; props?: Record<string, unknown> };
  } catch {
    return undefined;
  }
}
