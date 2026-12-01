import { isEmbedPlayerUrl, youtubePlaybackUrl } from '@admin/common/editor/embed-url';
import { isRichTextCellBlock, isRichTextCellMedia, isRichTextCellTable, isRichTextInlineNode, isRichTextTableCell } from './types';
import type { RichTextInlineNode, RichTextNode, RichTextStyles, RichTextTableCell, RichTextTextNode } from './types';
import { msg } from "@admin/common/i18n";

type TiptapNode = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: TiptapNode[] };
export type TiptapDocument = { type: 'doc'; content: TiptapNode[] };
const textMarkTypes = new Set(['bold', 'italic', 'underline', 'strike', 'code']);
const noStyles: RichTextStyles = {};
const noBlockProps: Record<string, unknown> = {};
const noBlockChildren: RichTextNode[] = [];
const noInlineContent: RichTextInlineNode[] = [];
function marksFromStyles(styles: RichTextStyles | undefined) {
  const marks: TiptapNode['marks'] = [];
  const source = styles ?? noStyles;
  for (const type of textMarkTypes) if (source[type] === true) marks.push({ type });
  if (typeof source.backgroundColor === 'string') marks.push({ type: 'highlight', attrs: { color: source.backgroundColor } });
  const textStyle: Record<string, string> = {};
  if (typeof source.textColor === 'string') textStyle.color = source.textColor;
  if (typeof source.fontFamily === 'string') textStyle.fontFamily = source.fontFamily;
  if (typeof source.fontSize === 'string') textStyle.fontSize = source.fontSize;
  if (Object.keys(textStyle).length) marks.push({ type: 'textStyle', attrs: textStyle });
  return marks;
}

type MarkLike = { type: string | { name: string }; attrs?: Record<string, unknown> };

function markName(mark: MarkLike) {
  return typeof mark.type === "string" ? mark.type : mark.type.name;
}

function stylesFromMarks(marks: readonly MarkLike[] | undefined) {
  let styles: RichTextStyles | undefined;
  let link: MarkLike | undefined;
  for (const mark of marks ?? []) {
    const name = markName(mark);
    if (name === "link") {
      link ??= mark;
      continue;
    }
    if (textMarkTypes.has(name)) {
      styles ??= {};
      styles[name] = true;
    }
    if (name === "highlight" && typeof mark.attrs?.color === "string") {
      styles ??= {};
      styles.backgroundColor = mark.attrs.color;
    }
    if (name === "textStyle") {
      if (typeof mark.attrs?.color === "string") {
        styles ??= {};
        styles.textColor = mark.attrs.color;
      }
      if (typeof mark.attrs?.fontFamily === "string") {
        styles ??= {};
        styles.fontFamily = mark.attrs.fontFamily;
      }
      if (typeof mark.attrs?.fontSize === "string") {
        styles ??= {};
        styles.fontSize = mark.attrs.fontSize;
      }
    }
  }
  return { styles: styles ?? noStyles, link };
}

function sameStyleRecord(left: RichTextStyles | undefined, right: RichTextStyles | undefined) {
  if (left === right) return true;
  const leftStyles = left ?? noStyles;
  const rightStyles = right ?? noStyles;
  if (leftStyles === rightStyles) return true;
  for (const key in leftStyles) {
    if (Object.hasOwn(leftStyles, key) && leftStyles[key] !== rightStyles[key]) return false;
  }
  for (const key in rightStyles) {
    if (Object.hasOwn(rightStyles, key) && leftStyles[key] !== rightStyles[key]) return false;
  }
  return true;
}

function textToTiptap(text: string, marks: TiptapNode['marks'], breaks: boolean): TiptapNode[] {
  if (!breaks || !text.includes('\n')) return text ? [{ type: 'text', text, ...(marks?.length ? { marks } : {}) }] : [];
  const parts = text.split('\n');
  const nodes: TiptapNode[] = [];
  parts.forEach((part, index) => {
    if (part) nodes.push({ type: 'text', text: part, ...(marks?.length ? { marks } : {}) });
    if (index < parts.length - 1) nodes.push({ type: 'hardBreak' });
  });
  return nodes;
}

function inlineToTiptap(node: RichTextInlineNode, breaks = true): TiptapNode[] {
  if (node.type === 'text') return textToTiptap(node.text, marksFromStyles(node.styles), breaks);
  const link = {
    type: 'link',
    attrs: {
      href: node.href ?? '#',
      target: node.target ?? '_self',
      rel: node.target === '_blank' ? 'noopener noreferrer' : null,
      ...(node.referenceKey ? { 'data-cms-ref': node.referenceKey } : {}),
    },
  };
  return node.content.flatMap((child) => inlineToTiptap(child, breaks).map((item) => ({
    ...item,
    marks: [...(item.marks ?? []), link],
  })));
}

function inlineFromTiptap(nodes: readonly TiptapNode[] = []): RichTextInlineNode[] {
  const output: RichTextInlineNode[] = [];
  for (const node of nodes) appendInline(output, node.type, node.text, node.marks);
  return output;
}

function appendInline(output: RichTextInlineNode[], type: string, text: string | undefined, marks: readonly MarkLike[] | undefined) {
  if (type === "hardBreak") {
    const previous = output.at(-1);
    if (previous?.type === "text") previous.text += "\n";
    else if (previous?.type === "link") {
      const last = previous.content.at(-1);
      if (last) last.text += "\n";
      else previous.content.push({ type: "text", text: "\n", styles: noStyles });
    } else output.push({ type: "text", text: "\n", styles: noStyles });
    return;
  }
  if (type !== "text") return;
  const { styles, link } = stylesFromMarks(marks);
  const inline: RichTextTextNode = { type: "text", text: text ?? "", styles };
  if (link && (typeof link.attrs?.href === "string" || typeof link.attrs?.["data-cms-ref"] === "string")) {
    const previous = output.at(-1);
    const referenceKey = typeof link.attrs["data-cms-ref"] === "string" ? link.attrs["data-cms-ref"] : undefined;
    const href = typeof link.attrs?.href === "string" && !(referenceKey && link.attrs.href === "#") ? link.attrs.href : undefined;
    const target = link.attrs.target === "_blank" ? "_blank" as const : undefined;
    if (previous?.type === "link" && previous.href === href && previous.referenceKey === referenceKey && previous.target === target) {
      const last = previous.content.at(-1);
      if (last?.text.endsWith("\n") && sameStyleRecord(last.styles, inline.styles)) last.text += inline.text;
      else previous.content.push(inline);
    } else output.push({ type: "link", ...(referenceKey ? { referenceKey } : {}), ...(href !== undefined ? { href } : {}), ...(target ? { target } : {}), content: [inline] });
    return;
  }
  const previous = output.at(-1);
  if (previous?.type === "text" && previous.text.endsWith("\n") && sameStyleRecord(previous.styles, inline.styles)) previous.text += inline.text;
  else output.push(inline);
}

function preservedBlock(block: RichTextNode): TiptapNode {
  return { type: 'siteneraPreservedBlock', attrs: { value: JSON.stringify(block), label: `${block.type} RichText block` } };
}

function tableToTiptap(block: RichTextNode): TiptapNode {
  const content = block.content && !Array.isArray(block.content) ? block.content : {};
  const rows = Array.isArray(content.rows) ? content.rows : [];
  return {
    type: 'table',
    content: rows.map((candidate) => {
      const row = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate as { cells?: unknown } : {};
      return {
        type: 'tableRow',
        content: (Array.isArray(row.cells) ? row.cells : []).filter(isRichTextTableCell).map((cell) => {
          const props = cell.props ?? {};
          return {
            type: props.header === true ? 'tableHeader' : 'tableCell',
            attrs: {
              colspan: Math.max(1, Number(props.colspan) || 1),
              rowspan: Math.max(1, Number(props.rowspan) || 1),
              ...(Array.isArray(props.colwidth) ? { colwidth: props.colwidth } : {}),
            },
            content: cellContentToTiptap(cell),
          };
        }),
      };
    }),
  };
}

const nativeStyleKeys = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'backgroundColor', 'textColor', 'fontFamily', 'fontSize']);

function hasUnsupportedInlineContent(block: RichTextNode) {
  if (!Array.isArray(block.content)) return block.content !== undefined;
  return block.content.some((inline) => {
    const textNodes = inline.type === 'link' ? inline.content : [inline];
    return textNodes.some((text) => Object.keys(text.styles ?? {}).some((key) => !nativeStyleKeys.has(key)));
  });
}

function hasKeysOutside(value: Record<string, unknown> | undefined, allowed: readonly string[]) {
  return Object.keys(value ?? {}).some((key) => !allowed.includes(key));
}

function allowsNestedChildren(type: string) {
  return type === 'quote' || type === 'bulletListItem' || type === 'numberedListItem' || type === 'checkListItem' || type === 'toggleListItem';
}

function requiresPreservation(block: RichTextNode) {
  if (block.type === 'table') return Boolean(block.id || (block.children?.length ?? 0) > 0 || hasKeysOutside(block.props, []));
  if (block.id || (!allowsNestedChildren(block.type) && (block.children?.length ?? 0) > 0) || hasUnsupportedInlineContent(block)) return true;
  if (block.type === 'paragraph') return hasKeysOutside(block.props, ['textAlign']);
  if (block.type === 'heading') return hasKeysOutside(block.props, ['level', 'textAlign']);
  if (block.type === 'codeBlock') return hasKeysOutside(block.props, ['language']);
  if (block.type === 'image') return hasKeysOutside(block.props, ['url', 'caption', 'referenceKey', 'name', 'provider', 'label', 'assetAlt', 'assetWidth', 'assetHeight']);
  if (block.type === 'video' || block.type === 'audio') return hasKeysOutside(block.props, ['provider', 'url', 'caption', 'referenceKey', 'name', 'label', 'assetAlt', 'assetWidth', 'assetHeight']);
  if (block.type === 'file') return hasKeysOutside(block.props, ['url', 'caption', 'referenceKey', 'name', 'provider', 'label', 'assetAlt']);
  if (block.type === 'checkListItem') return hasKeysOutside(block.props, ['checked', 'textAlign']);
  if (block.type === 'toggleListItem' || block.type === 'quote' || block.type === 'bulletListItem' || block.type === 'numberedListItem') return hasKeysOutside(block.props, ['textAlign']);
  return hasKeysOutside(block.props, []);
}

function blockToTiptap(block: RichTextNode): TiptapNode {
  if (requiresPreservation(block)) return preservedBlock(block);
  const content = Array.isArray(block.content) ? block.content.flatMap((inline) => inlineToTiptap(inline, block.type !== 'codeBlock')) : [];
  if (block.type === 'paragraph') return { type: 'paragraph', attrs: { textAlign: block.props?.textAlign ?? null }, content };
  if (block.type === 'heading') return { type: 'heading', attrs: { level: Number(block.props?.level) || 2, textAlign: block.props?.textAlign ?? null }, content };
  if (block.type === 'quote') return { type: 'blockquote', content: appendTiptapBlocks([alignedParagraph(block, content)], block.children ?? []) };
  if (block.type === 'codeBlock') return { type: 'codeBlock', attrs: { language: block.props?.language }, content };
  if (block.type === 'divider') return { type: 'horizontalRule' };
  if (block.type === 'image') return mediaNode('image', block);
  if (block.type === 'video') return mediaNode('video', block);
  if (block.type === 'audio') return mediaNode('audio', block);
  if (block.type === 'file') return fileNode(block);
  if (block.type === 'checkListItem') return { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: block.props?.checked === true }, content: appendTiptapBlocks([alignedParagraph(block, content)], block.children ?? []) }] };
  if (block.type === 'toggleListItem') return { type: 'cmsToggle', content: appendTiptapBlocks([alignedParagraph(block, content)], block.children ?? []) };
  if (block.type === 'table') return tableToTiptap(block);
  if (block.type === 'bulletListItem' || block.type === 'numberedListItem') return {
    type: block.type === 'bulletListItem' ? 'bulletList' : 'orderedList',
    content: [{ type: 'listItem', content: appendTiptapBlocks([alignedParagraph(block, content)], block.children ?? []) }],
  };
  return preservedBlock(block);
}

function appendTiptapBlocks(content: TiptapNode[], blocks: readonly RichTextNode[]) {
  for (const block of blocks) {
    const next = blockToTiptap(block);
    const last = content.at(-1);
    if (last?.content && next.content && last.type === next.type && (next.type === 'bulletList' || next.type === 'orderedList' || next.type === 'taskList')) {
      last.content.push(...next.content);
      continue;
    }
    content.push(next);
  }
  return content;
}

export function toTiptapDocument(value: readonly RichTextNode[]): TiptapDocument {
  const content = appendTiptapBlocks([], value);
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

function blockFromTiptap(node: TiptapNode, blocks: { push: (block: RichTextNode) => void }) {
  if (node.type === 'paragraph') {
    blocks.push({ type: 'paragraph', props: textAlignProps(node.attrs?.textAlign), content: inlineFromTiptap(node.content), children: noBlockChildren });
    return;
  }
  if (node.type === 'heading') {
    blocks.push({ type: 'heading', props: { level: Number(node.attrs?.level) || 2, ...textAlignProps(node.attrs?.textAlign) }, content: inlineFromTiptap(node.content), children: noBlockChildren });
    return;
  }
  if (node.type === 'blockquote') {
    const source = node.content ?? [];
    const first = source[0];
    const inlineHost = first?.type === 'paragraph';
    blocks.push({
      type: 'quote',
      props: hostAlign(first),
      content: inlineHost ? inlineFromTiptap(first.content) : noInlineContent,
      children: blocksFromTiptap(inlineHost ? source.slice(1) : source),
    });
    return;
  }
  if (node.type === 'codeBlock') {
    blocks.push({ type: 'codeBlock', props: { language: typeof node.attrs?.language === 'string' ? node.attrs.language : '' }, content: inlineFromTiptap(node.content), children: noBlockChildren });
    return;
  }
  if (node.type === 'horizontalRule') {
    blocks.push({ type: 'divider', props: noBlockProps, content: noInlineContent, children: noBlockChildren });
    return;
  }
  if (node.type === 'image') {
    blocks.push(mediaBlock('image', node));
    return;
  }
  if (node.type === 'youtube') {
    blocks.push(mediaBlock('video', node, 'youtube'));
    return;
  }
  if (node.type === 'cmsVideo') {
    blocks.push(mediaBlock('video', node));
    return;
  }
  if (node.type === 'cmsAudio') {
    blocks.push(mediaBlock('audio', node));
    return;
  }
  if (node.type === 'cmsEmbed') {
    blocks.push(mediaBlock(node.attrs?.media === 'audio' ? 'audio' : 'video', node));
    return;
  }
  if (node.type === 'cmsFile') {
    blocks.push(fileBlock(node));
    return;
  }
  if (node.type === 'table') {
    blocks.push({
      type: 'table',
      props: noBlockProps,
      content: {
        rows: (node.content ?? []).filter((row) => row.type === 'tableRow').map((row) => ({
          cells: (row.content ?? []).filter((cell) => cell.type === 'tableCell' || cell.type === 'tableHeader').map((cell) => ({
            content: cellContentFromTiptap(cell.content ?? []),
            props: {
              colspan: Math.max(1, Number(cell.attrs?.colspan) || 1),
              rowspan: Math.max(1, Number(cell.attrs?.rowspan) || 1),
              ...(cell.type === 'tableHeader' ? { header: true } : {}),
              ...(Array.isArray(cell.attrs?.colwidth) ? { colwidth: cell.attrs.colwidth } : {}),
              ...cellTextAlign(cell.content),
            },
          })),
        })),
      },
      children: noBlockChildren,
    });
    return;
  }
  if (node.type === 'taskList') {
    for (const item of node.content ?? []) {
      blocks.push({
        type: 'checkListItem',
        props: { checked: item.attrs?.checked === true, ...hostAlign(item.content?.[0]) },
        content: inlineFromTiptap(item.content?.[0]?.content),
        children: blocksFromTiptap((item.content ?? []).slice(1)),
      });
    }
    return;
  }
  if (node.type === 'cmsToggle') {
    blocks.push({
      type: 'toggleListItem',
      props: hostAlign(node.content?.[0]),
      content: inlineFromTiptap(node.content?.[0]?.content),
      children: blocksFromTiptap((node.content ?? []).slice(1)),
    });
    return;
  }
  if (node.type === 'bulletList' || node.type === 'orderedList') {
    const type = node.type === 'bulletList' ? 'bulletListItem' : 'numberedListItem';
    for (const item of node.content ?? []) {
      blocks.push({
        type,
        props: hostAlign(item.content?.[0]),
        content: inlineFromTiptap(item.content?.[0]?.content),
        children: blocksFromTiptap((item.content ?? []).slice(1)),
      });
    }
    return;
  }
  if (node.type === 'siteneraPreservedBlock' && typeof node.attrs?.value === 'string') {
    const parsed: unknown = JSON.parse(node.attrs.value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as { type?: unknown }).type === 'string') {
      blocks.push(parsed as RichTextNode);
      return;
    }
    throw new Error(msg('Invalid preserved Sitenera RichText block.'));
  }
  throw new Error(`Unsupported Tiptap RichText node: ${node.type}`);
}

function blocksFromTiptap(nodes: readonly TiptapNode[]): RichTextNode[] {
  if (nodes.length === 0) return noBlockChildren;
  const blocks: RichTextNode[] = [];
  for (const node of nodes) blockFromTiptap(node, blocks);
  return blocks;
}

function textAlignProps(value: unknown): Record<string, unknown> {
  return value === 'left' || value === 'center' || value === 'right' || value === 'justify' ? { textAlign: value } : noBlockProps;
}

function alignedParagraph(block: RichTextNode, content: TiptapNode[]): TiptapNode {
  return { type: 'paragraph', attrs: { textAlign: block.props?.textAlign ?? null }, content };
}

function hostAlign(node: TiptapNode | undefined) {
  return node?.type === 'paragraph' || node?.type === 'heading' ? textAlignProps(node.attrs?.textAlign) : noBlockProps;
}

function cellTextAlign(blocks: readonly TiptapNode[] | undefined) {
  return hostAlign((blocks ?? []).find((block) => block.type === 'paragraph' || block.type === 'heading'));
}

function cellContentToTiptap(cell: RichTextTableCell): TiptapNode[] {
  const align = cell.props?.textAlign ?? null;
  const blocks: TiptapNode[] = [];
  let pending: RichTextInlineNode[] = [];
  const flush = () => {
    if (!pending.length) return;
    blocks.push({ type: 'paragraph', attrs: { textAlign: align }, content: pending.flatMap((node) => inlineToTiptap(node)) });
    pending = [];
  };
  for (const item of cell.content) {
    if (isRichTextCellMedia(item) || isRichTextCellTable(item) || isRichTextCellBlock(item)) {
      flush();
      appendTiptapBlocks(blocks, [item]);
      continue;
    }
    if (isRichTextInlineNode(item)) pending.push(item);
  }
  flush();
  return blocks.length ? blocks : [{ type: 'paragraph', attrs: { textAlign: align }, content: [] }];
}

function cellContentFromTiptap(blocks: readonly TiptapNode[]): RichTextTableCell['content'] {
  const content: RichTextTableCell['content'] = [];
  let inlineBlocks = 0;
  for (const block of blocks) {
    const media = cellMediaFromTiptap(block);
    if (media) {
      content.push(media);
      inlineBlocks = 0;
      continue;
    }
    if (block.type === 'table' || block.type === 'blockquote' || block.type === 'bulletList' || block.type === 'orderedList' || block.type === 'taskList' || block.type === 'cmsToggle' || block.type === 'siteneraPreservedBlock') {
      blockFromTiptap(block, content);
      inlineBlocks = 0;
      continue;
    }
    const inlines = inlineFromTiptap(block.content);
    if (inlineBlocks > 0) content.push({ type: 'text', text: '\n', styles: noStyles });
    content.push(...inlines);
    inlineBlocks += 1;
  }
  return content;
}

function cellMediaFromTiptap(node: TiptapNode): RichTextNode | undefined {
  if (node.type === 'image') return mediaBlock('image', node);
  if (node.type === 'youtube') return mediaBlock('video', node, 'youtube');
  if (node.type === 'cmsVideo') return mediaBlock('video', node);
  if (node.type === 'cmsAudio') return mediaBlock('audio', node);
  if (node.type === 'cmsEmbed') return mediaBlock(node.attrs?.media === 'audio' ? 'audio' : 'video', node);
  if (node.type === 'cmsFile') return fileBlock(node);
  if (node.type !== 'siteneraPreservedBlock' || typeof node.attrs?.value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(node.attrs.value);
    return isRichTextCellMedia(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function referenceAttrs(block: RichTextNode) {
  const referenceKey = block.props?.referenceKey;
  return typeof referenceKey === 'string' && referenceKey ? { 'data-cms-ref': referenceKey } : {};
}

function mediaNode(kind: 'image' | 'video' | 'audio', block: RichTextNode): TiptapNode {
  const url = String(block.props?.url ?? '');
  const reference = referenceAttrs(block);
  if (kind === 'image') return { type: 'image', attrs: { src: url, alt: block.props?.assetAlt ?? block.props?.name ?? block.props?.caption ?? '', ...reference } };
  const youtube = kind === 'video' ? youtubePlaybackUrl(url) : '';
  if (youtube) return { type: 'youtube', attrs: { src: youtube, ...reference } };
  if (isEmbedPlayerUrl(url)) return { type: 'cmsEmbed', attrs: { src: url, media: kind, ...reference } };
  return { type: kind === 'video' ? 'cmsVideo' : 'cmsAudio', attrs: { src: url, ...reference } };
}

function fileNode(block: RichTextNode): TiptapNode {
  const stored = Array.isArray(block.content) ? block.content.flatMap((node) => inlineToTiptap(node)) : [];
  const label = typeof block.props?.name === 'string' ? block.props.name : '';
  return {
    type: 'cmsFile',
    attrs: { href: String(block.props?.url ?? ''), label, ...referenceAttrs(block) },
    content: stored.length ? stored : label ? [{ type: 'text', text: label }] : [],
  };
}

function fileBlock(node: TiptapNode): RichTextNode {
  const content = inlineFromTiptap(node.content);
  const label = typeof node.attrs?.label === 'string' ? node.attrs.label : '';
  const text = content.flatMap((inline) => inline.type === 'text' ? [inline.text] : inline.content.map((item) => item.text)).join('');
  return {
    type: 'file',
    props: { ...mediaProps(node), ...(!node.attrs?.['data-cms-ref'] && label && text === label ? { name: label } : {}) },
    content: text === label ? noInlineContent : content,
    children: noBlockChildren,
  };
}

function mediaProps(node: TiptapNode): Record<string, unknown> {
  const referenceKey = node.attrs?.['data-cms-ref'];
  return {
    url: node.attrs?.src ?? node.attrs?.href ?? '',
    ...(node.type === 'image' && !referenceKey && node.attrs?.alt ? { name: node.attrs.alt } : {}),
    ...(typeof referenceKey === 'string' && referenceKey ? { referenceKey } : {}),
  };
}

function youtubeEmbedUrl(value: string) {
  return youtubePlaybackUrl(value) || value;
}

function mediaBlock(type: 'image' | 'video' | 'audio', node: TiptapNode, provider?: string): RichTextNode {
  const props = mediaProps(node);
  if (provider === 'youtube' && typeof props.url === 'string') props.url = youtubeEmbedUrl(props.url);
  return {
    type,
    props: { ...props, ...(provider ? { provider } : {}) },
    content: noInlineContent,
    children: noBlockChildren,
  };
}

const nativeRichTextTypes = new Set(['paragraph', 'heading', 'quote', 'codeBlock', 'divider', 'image', 'video', 'audio', 'file', 'checkListItem', 'toggleListItem', 'table', 'bulletListItem', 'numberedListItem']);

function isUnsupportedRichText(block: RichTextNode) {
  return !nativeRichTextTypes.has(block.type) || requiresPreservation(block);
}

function containsUnsupported(nodes: readonly RichTextNode[]) {
  const visit = (blocks: readonly RichTextNode[]): boolean => {
    for (const block of blocks) {
      if (isUnsupportedRichText(block)) return true;
      if (block.children?.length && visit(block.children)) return true;
    }
    return false;
  };
  return visit(nodes);
}

function unsupportedCounts(nodes: readonly RichTextNode[]) {
  const counts = new Map<string, number>();
  const visit = (blocks: readonly RichTextNode[]) => {
    for (const block of blocks) {
      if (isUnsupportedRichText(block)) {
        const key = JSON.stringify(block);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        continue;
      }
      if (block.children?.length) visit(block.children);
    }
  };
  visit(nodes);
  return counts;
}

function allowedPropKeys(type: string) {
  if (type === 'heading') return ['level', 'textAlign'];
  if (type === 'codeBlock') return ['language'];
  if (type === 'image') return ['url', 'caption', 'referenceKey', 'name', 'provider', 'label', 'assetAlt', 'assetWidth', 'assetHeight'];
  if (type === 'video' || type === 'audio') return ['provider', 'url', 'caption', 'referenceKey', 'name', 'label', 'assetAlt', 'assetWidth', 'assetHeight'];
  if (type === 'file') return ['url', 'caption', 'referenceKey', 'name', 'provider', 'label', 'assetAlt'];
  if (type === 'checkListItem') return ['checked', 'textAlign'];
  if (type === 'paragraph' || type === 'quote' || type === 'bulletListItem' || type === 'numberedListItem' || type === 'toggleListItem') return ['textAlign'];
  return [];
}

function supportedStyles(styles: RichTextStyles | undefined) {
  return Object.fromEntries(Object.entries(styles ?? {}).filter(([key]) => nativeStyleKeys.has(key)));
}

function supportedInlines(content: RichTextNode['content']): RichTextInlineNode[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((inline): RichTextInlineNode[] => {
    if (inline.type === 'text') return [{ type: 'text' as const, text: inline.text, styles: supportedStyles(inline.styles) }];
    if (inline.type !== 'link') return [];
    const text = inline.content.map((item) => ({ type: 'text' as const, text: item.text, styles: supportedStyles(item.styles) }));
    if (!inline.referenceKey && typeof inline.href !== 'string') return text;
    return [{ type: 'link' as const, ...(inline.referenceKey ? { referenceKey: inline.referenceKey } : {}), ...(inline.href !== undefined ? { href: inline.href } : {}), ...(inline.target === '_blank' ? { target: '_blank' as const } : {}), content: text }];
  });
}

function salvageBlocks(blocks: readonly RichTextNode[]): RichTextNode[] {
  return blocks.flatMap((block) => salvageRichText(block, salvageBlocks));
}

function supportedCellContent(content: RichTextTableCell['content']): RichTextTableCell['content'] {
  const next: RichTextTableCell['content'] = [];
  for (const item of content) {
    if (isRichTextCellMedia(item) || isRichTextCellTable(item) || isRichTextCellBlock(item)) {
      next.push(...salvageRichText(item, salvageBlocks));
      continue;
    }
    if (isRichTextInlineNode(item)) next.push(...supportedInlines([item]));
  }
  return next;
}

function supportedTable(content: Record<string, unknown>) {
  const rows = Array.isArray(content.rows) ? content.rows : [];
  return {
    rows: rows.map((row) => {
      const record = row && typeof row === 'object' && !Array.isArray(row) ? row as { cells?: unknown } : {};
      const cells = Array.isArray(record.cells) ? record.cells : [];
      return {
        cells: cells.filter(isRichTextTableCell).map(cell => ({
          content: supportedCellContent(cell.content),
          ...(cell.props ? { props: cell.props } : {}),
        })),
      };
    }),
  };
}

function salvageRichText(block: RichTextNode, visit: (blocks: readonly RichTextNode[]) => RichTextNode[]): RichTextNode[] {
  const children = visit(block.children ?? []);
  if (!nativeRichTextTypes.has(block.type)) {
    const inlines = supportedInlines(block.content);
    return [...(inlines.length ? [{ type: 'paragraph', props: noBlockProps, content: inlines, children: noBlockChildren }] : []), ...children];
  }
  const props = Object.fromEntries(Object.entries(block.props ?? {}).filter(([key]) => allowedPropKeys(block.type).includes(key)));
  const content = block.type === 'table'
    ? supportedTable(block.content && typeof block.content === 'object' && !Array.isArray(block.content) ? block.content : {})
    : supportedInlines(block.content);
  if (allowsNestedChildren(block.type)) return [{ type: block.type, props, content, children }];
  return [{ type: block.type, props, content, children: noBlockChildren }, ...children];
}

export function isNativeRichText(nodes: readonly RichTextNode[]) {
  return !containsUnsupported(nodes);
}

export function takeEditorRichText(native: boolean, previous: readonly RichTextNode[], next: RichTextNode[]) {
  if (native) return { native: true, content: next };
  const content = acceptRichTextChanges(previous, next);
  return { native: content === next, content };
}

/** Keeps stored blocks, and reduces new unsupported structures to the parts RichText can edit. */
export function acceptRichTextChanges(previous: readonly RichTextNode[], next: readonly RichTextNode[]): RichTextNode[] {
  if (!containsUnsupported(previous) && !containsUnsupported(next)) return next as RichTextNode[];
  const remaining = unsupportedCounts(previous);
  const visit = (blocks: readonly RichTextNode[]): RichTextNode[] => blocks.flatMap((block) => {
    if (isUnsupportedRichText(block)) {
      const key = JSON.stringify(block);
      const left = remaining.get(key) ?? 0;
      if (left >= 1) {
        remaining.set(key, left - 1);
        return [block];
      }
      return salvageRichText(block, visit);
    }
    return [block.children ? { ...block, children: visit(block.children) } : block];
  });
  return visit(next);
}

const resolvedRichProps = new Set(["url", "name", "provider", "label", "assetAlt", "assetWidth", "assetHeight"]);

export function sameEditingRichText(left: readonly RichTextNode[], right: readonly RichTextNode[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!sameEditingNode(left[index], right[index])) return false;
  }
  return true;
}

function sameEditingNode(left: RichTextNode | undefined, right: RichTextNode | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.type !== right.type || left.id !== right.id) return false;
  if (!sameEditingProps(left.props, right.props)) return false;
  if (!sameEditingContent(left.content, right.content)) return false;
  return sameEditingRichText(left.children ?? [], right.children ?? []);
}

function sameEditingProps(left: Record<string, unknown> | undefined, right: Record<string, unknown> | undefined): boolean {
  const leftProps = left ?? {};
  const rightProps = right ?? {};
  const ignore = typeof leftProps.referenceKey === "string" || typeof rightProps.referenceKey === "string";
  const keys = new Set<string>();
  for (const key of Object.keys(leftProps)) if (!ignore || !resolvedRichProps.has(key)) keys.add(key);
  for (const key of Object.keys(rightProps)) if (!ignore || !resolvedRichProps.has(key)) keys.add(key);
  for (const key of keys) if (leftProps[key] !== rightProps[key]) return false;
  return true;
}

function sameEditingContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameEditingItem(left[index], right[index])) return false;
    }
    return true;
  }
  const leftRows = tableRows(left);
  const rightRows = tableRows(right);
  if (!leftRows || !rightRows || leftRows.length !== rightRows.length) return false;
  for (let index = 0; index < leftRows.length; index += 1) {
    const leftCells = tableCells(leftRows[index]);
    const rightCells = tableCells(rightRows[index]);
    if (leftCells.length !== rightCells.length) return false;
    for (let cell = 0; cell < leftCells.length; cell += 1) {
      if (!sameEditingProps(leftCells[cell]?.props, rightCells[cell]?.props)) return false;
      if (!sameEditingContent(leftCells[cell]?.content, rightCells[cell]?.content)) return false;
    }
  }
  return true;
}

function sameEditingItem(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (isRichTextInlineNode(left) && isRichTextInlineNode(right)) return sameEditingInline(left, right);
  if ((isRichTextCellMedia(left) || isRichTextCellTable(left) || isRichTextCellBlock(left)) && isRichTextNode(right)) return sameEditingNode(left, right);
  return false;
}

function isRichTextNode(value: unknown): value is RichTextNode {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && typeof (value as { type?: unknown }).type === "string");
}

function sameEditingInline(left: RichTextInlineNode, right: RichTextInlineNode): boolean {
  if (left.type !== right.type) return false;
  if (left.type === "text" && right.type === "text") return left.text === right.text && sameEditingStyles(left.styles, right.styles);
  if (left.type !== "link" || right.type !== "link") return false;
  if (left.referenceKey || right.referenceKey) {
    return left.referenceKey === right.referenceKey &&
      (right.href === undefined || left.href === right.href) &&
      (!(right.href || right.target) || left.target === right.target) &&
      sameEditingContent(left.content, right.content);
  }
  return left.href === right.href && left.target === right.target && sameEditingContent(left.content, right.content);
}

function sameEditingStyles(left: RichTextStyles | undefined, right: RichTextStyles | undefined): boolean {
  if (left === right) return true;
  const leftStyles = left ?? {};
  const rightStyles = right ?? {};
  const keys = new Set([...Object.keys(leftStyles), ...Object.keys(rightStyles)]);
  for (const key of keys) if (leftStyles[key] !== rightStyles[key]) return false;
  return true;
}

function tableRows(content: unknown): unknown[] | undefined {
  if (!content || typeof content !== "object" || Array.isArray(content) || !Array.isArray((content as { rows?: unknown }).rows)) return undefined;
  return (content as { rows: unknown[] }).rows;
}

function tableCells(row: unknown): RichTextTableCell[] {
  if (!row || typeof row !== "object" || Array.isArray(row) || !Array.isArray((row as { cells?: unknown }).cells)) return [];
  return (row as { cells: unknown[] }).cells.filter(isRichTextTableCell);
}

export function fromTiptapDocument(value: unknown): RichTextNode[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('Invalid Tiptap document.'));
  const document = value as Partial<TiptapDocument>;
  if (document.type !== 'doc' || !Array.isArray(document.content)) throw new Error(msg('Invalid Tiptap document.'));
  const blocks: RichTextNode[] = [];
  for (const node of document.content) blockFromTiptap(node, blocks);
  return blocks;
}

type EditorNode = {
  type: { name: string };
  attrs: { readonly [key: string]: unknown };
  children: readonly EditorNode[];
  text?: string;
  marks?: readonly MarkLike[];
  toJSON: () => TiptapNode;
};
type CachedEditorBlocks = { role: string; blocks: readonly RichTextNode[] };
type StoredTableCell = { content: RichTextTableCell["content"]; props: Record<string, unknown> };
type StoredTableRow = { cells: StoredTableCell[] };

const editorBlocks = new WeakMap<EditorNode, CachedEditorBlocks>();
const storedTableCells = new WeakMap<EditorNode, StoredTableCell>();
const storedTableRows = new WeakMap<EditorNode, StoredTableRow>();

export function fromEditorDocument(doc: { children: readonly EditorNode[] }): RichTextNode[] {
  const blocks: RichTextNode[] = [];
  for (const child of doc.children) pushBlocks(cachedEditorBlocks(child), blocks);
  return blocks;
}

function cachedEditorBlocks(node: EditorNode, role = node.type.name): readonly RichTextNode[] {
  const cached = editorBlocks.get(node);
  if (cached?.role === role) return cached.blocks;
  const blocks: RichTextNode[] = [];
  writeEditorNode(node, role, blocks);
  editorBlocks.set(node, { role, blocks });
  return blocks;
}

function writeEditorNode(node: EditorNode, role: string, blocks: RichTextNode[]) {
  if (role === "bulletListItem" || role === "numberedListItem" || role === "checkListItem" || role === "toggleListItem") {
    writeEditorItem(node, role, blocks);
    return;
  }
  const name = node.type.name;
  if (name === "bulletList" || name === "orderedList") {
    const itemRole = name === "bulletList" ? "bulletListItem" : "numberedListItem";
    for (const child of node.children) pushBlocks(cachedEditorBlocks(child, itemRole), blocks);
    return;
  }
  if (name === "taskList") {
    for (const child of node.children) pushBlocks(cachedEditorBlocks(child, "checkListItem"), blocks);
    return;
  }
  if (name === "cmsToggle") {
    writeEditorItem(node, "toggleListItem", blocks);
    return;
  }
  if (name === "blockquote") {
    writeEditorQuote(node, blocks);
    return;
  }
  if (name === "table") {
    blocks.push(tableFromEditor(node));
    return;
  }
  writeEditorLeaf(node, blocks);
}

function writeEditorLeaf(node: EditorNode, blocks: RichTextNode[]) {
  const name = node.type.name;
  if (name === "paragraph" || name === "heading" || name === "codeBlock") {
    const content = inlineFromEditor(node.children);
    if (name === "paragraph") blocks.push({ type: "paragraph", props: textAlignProps(node.attrs.textAlign), content, children: noBlockChildren });
    else if (name === "heading") blocks.push({ type: "heading", props: { level: Number(node.attrs.level) || 2, ...textAlignProps(node.attrs.textAlign) }, content, children: noBlockChildren });
    else blocks.push({ type: "codeBlock", props: { language: typeof node.attrs.language === "string" ? node.attrs.language : "" }, content, children: noBlockChildren });
    return;
  }
  if (name === "horizontalRule") {
    blocks.push({ type: "divider", props: noBlockProps, content: noInlineContent, children: noBlockChildren });
    return;
  }
  const view = { type: name, attrs: node.attrs };
  if (name === "image") {
    blocks.push(mediaBlock("image", view));
    return;
  }
  if (name === "youtube") {
    blocks.push(mediaBlock("video", view, "youtube"));
    return;
  }
  if (name === "cmsVideo") {
    blocks.push(mediaBlock("video", view));
    return;
  }
  if (name === "cmsAudio") {
    blocks.push(mediaBlock("audio", view));
    return;
  }
  if (name === "cmsEmbed") {
    blocks.push(mediaBlock(node.attrs.media === "audio" ? "audio" : "video", view));
    return;
  }
  if (name === "cmsFile") {
    blocks.push(fileBlock({ ...view, content: node.children.map((child) => ({ type: child.type.name, text: child.text, marks: child.marks?.map((mark) => ({ type: markName(mark), attrs: mark.attrs })) })) }));
    return;
  }
  if (name === "siteneraPreservedBlock") {
    blockFromTiptap(view, blocks);
    return;
  }
  blockFromTiptap(node.toJSON(), blocks);
}

function inlineFromEditor(nodes: readonly EditorNode[]): RichTextInlineNode[] {
  const output: RichTextInlineNode[] = [];
  for (const node of nodes) appendInline(output, node.type.name, node.text, node.marks);
  return output;
}

function writeEditorItem(node: EditorNode, type: "bulletListItem" | "numberedListItem" | "checkListItem" | "toggleListItem", blocks: RichTextNode[]) {
  const first = node.children[0];
  blocks.push({
    type,
    props: type === "checkListItem" ? { checked: node.attrs.checked === true, ...hostAlignEditor(first) } : hostAlignEditor(first),
    content: inlineContentOf(first),
    children: nestedEditorBlocks(node.children, 1),
  });
}

function writeEditorQuote(node: EditorNode, blocks: RichTextNode[]) {
  const first = node.children[0];
  const inlineHost = first?.type.name === "paragraph";
  blocks.push({
    type: "quote",
    props: hostAlignEditor(first),
    content: inlineHost ? inlineContentOf(first) : noInlineContent,
    children: nestedEditorBlocks(node.children, inlineHost ? 1 : 0),
  });
}

function tableFromEditor(node: EditorNode): RichTextNode {
  const rows: StoredTableRow[] = [];
  for (const child of node.children) if (child.type.name === "tableRow") rows.push(storedTableRow(child));
  return { type: "table", props: noBlockProps, content: { rows }, children: noBlockChildren };
}

function storedTableRow(row: EditorNode): StoredTableRow {
  const cached = storedTableRows.get(row);
  if (cached) return cached;
  const cells: StoredTableCell[] = [];
  for (const child of row.children) {
    const name = child.type.name;
    if (name === "tableCell" || name === "tableHeader") cells.push(storedTableCell(child));
  }
  const next = { cells };
  storedTableRows.set(row, next);
  return next;
}

function storedTableCell(cell: EditorNode): StoredTableCell {
  const cached = storedTableCells.get(cell);
  if (cached) return cached;
  const next = {
    content: cellContentFromEditor(cell),
    props: {
      colspan: Math.max(1, Number(cell.attrs.colspan) || 1),
      rowspan: Math.max(1, Number(cell.attrs.rowspan) || 1),
      ...(cell.type.name === "tableHeader" ? { header: true } : {}),
      ...(Array.isArray(cell.attrs.colwidth) ? { colwidth: cell.attrs.colwidth } : {}),
      ...cellAlignEditor(cell),
    },
  };
  storedTableCells.set(cell, next);
  return next;
}

function cellContentFromEditor(cell: EditorNode): RichTextTableCell["content"] {
  const content: RichTextTableCell["content"] = [];
  let inlineBlocks = 0;
  for (const block of cell.children) {
    const name = block.type.name;
    if (name === "image" || name === "youtube" || name === "cmsVideo" || name === "cmsAudio" || name === "cmsEmbed" || name === "cmsFile" || name === "siteneraPreservedBlock") {
      const media = cellMediaFromTiptap({ type: name, attrs: block.attrs });
      if (media) {
        content.push(media);
        inlineBlocks = 0;
        continue;
      }
    }
    if (name === "table" || name === "blockquote" || name === "bulletList" || name === "orderedList" || name === "taskList" || name === "cmsToggle" || name === "siteneraPreservedBlock") {
      pushBlocks(cachedEditorBlocks(block), content);
      inlineBlocks = 0;
      continue;
    }
    const inlines = inlineContentOf(block);
    if (inlineBlocks > 0) content.push({ type: "text", text: "\n", styles: noStyles });
    for (let index = 0; index < inlines.length; index += 1) content.push(inlines[index]!);
    inlineBlocks += 1;
  }
  return content;
}

function cellAlignEditor(cell: EditorNode) {
  for (const child of cell.children) {
    const name = child.type.name;
    if (name === "paragraph" || name === "heading") return hostAlignEditor(child);
  }
  return noBlockProps;
}

function hostAlignEditor(node: EditorNode | undefined) {
  if (!node) return noBlockProps;
  const name = node.type.name;
  return name === "paragraph" || name === "heading" ? textAlignProps(node.attrs.textAlign) : noBlockProps;
}

function inlineContentOf(node: EditorNode | undefined): RichTextInlineNode[] {
  if (!node) return noInlineContent;
  const name = node.type.name;
  if (name === "paragraph" || name === "heading" || name === "codeBlock") {
    const content = cachedEditorBlocks(node)[0]?.content;
    return Array.isArray(content) ? content : noInlineContent;
  }
  return inlineFromEditor(node.children);
}

function nestedEditorBlocks(nodes: readonly EditorNode[], start = 0): RichTextNode[] {
  if (start >= nodes.length) return noBlockChildren;
  const blocks: RichTextNode[] = [];
  for (let index = start; index < nodes.length; index += 1) pushBlocks(cachedEditorBlocks(nodes[index]!), blocks);
  return blocks;
}

function pushBlocks(part: readonly RichTextNode[], blocks: { push: (block: RichTextNode) => void }) {
  for (let index = 0; index < part.length; index += 1) blocks.push(part[index]!);
}
