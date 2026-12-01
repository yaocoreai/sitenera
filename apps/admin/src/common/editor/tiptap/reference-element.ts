import { isEmbedPlayerUrl } from '../embed-url';

export { isEmbedPlayerUrl };

type ReferenceAttributes = Record<string, unknown>;

/** Editor DOM for a CMS reference. Kind comes from the node, not the rendered attribute name. */
export function cmsReferenceElement(
  kind: string,
  src: string,
  label: string,
  attributes: ReferenceAttributes = {},
): [string, ReferenceAttributes, ...unknown[]] {
  if (kind === 'image') return ['img', { ...attributes, src, alt: label }];
  if ((kind === 'video' || kind === 'audio') && isEmbedPlayerUrl(src))
    return ['iframe', { ...attributes, src, title: label || kind }];
  if (kind === 'video') return ['video', { ...attributes, src, controls: 'true' }];
  if (kind === 'audio') return ['audio', { ...attributes, src, controls: 'true' }];
  return ['a', { ...attributes, href: src }, label || (kind === 'link' ? 'Link' : 'Download')];
}
