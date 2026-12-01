import type { TiptapEditorProps, TiptapToolbarAction } from '@admin/common/editor/tiptap/types';

export type RichTextStyles = Record<string, boolean | string>;
export type RichTextTextNode = { type: 'text'; text: string; styles?: RichTextStyles };
export type RichTextLinkNode = { type: 'link'; href?: string; target?: '_blank'; referenceKey?: string; content: RichTextTextNode[] };
export type RichTextInlineNode = RichTextTextNode | RichTextLinkNode;
export type RichTextTableCell = { content: Array<RichTextInlineNode | RichTextNode>; props?: Record<string, unknown> };

const richTextCellMediaTypes = new Set(['image', 'video', 'audio', 'file']);

export function isRichTextTableCell(value: unknown): value is RichTextTableCell {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'content' in value && Array.isArray(value.content));
}

export function isRichTextInlineNode(value: unknown): value is RichTextInlineNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return type === 'text' || type === 'link';
}

export function isRichTextCellMedia(value: unknown): value is RichTextNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && richTextCellMediaTypes.has(type);
}

export function isRichTextCellTable(value: unknown): value is RichTextNode {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && (value as { type?: unknown }).type === 'table');
}

const richTextCellBlockTypes = new Set(['quote', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem']);

export function isRichTextCellBlock(value: unknown): value is RichTextNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && richTextCellBlockTypes.has(type);
}

export type RichTextNode = {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: RichTextInlineNode[] | Record<string, unknown>;
  children?: RichTextNode[];
};

export type RichTextEditorProps = {
  value: readonly RichTextNode[];
  onChange?: (value: readonly RichTextNode[]) => void;
  onBlur?: () => void;
  disabled?: boolean;
  height?: number;
  /** Stretch the editor to the parent height instead of a fixed pixel height. */
  fill?: boolean;
  placeholder?: string;
  toolbarActions?: readonly TiptapToolbarAction[];
  selectFile?: TiptapEditorProps['selectFile'];
  selectLink?: TiptapEditorProps['selectLink'];
};
