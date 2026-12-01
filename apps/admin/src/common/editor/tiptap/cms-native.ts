import { mergeAttributes, Node, resolveExtensions, type Editor } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import Link, { isAllowedUri, type LinkOptions } from '@tiptap/extension-link';
import Youtube from '@tiptap/extension-youtube';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { isEmbedPlayerUrl } from '../embed-url';
import { cmsLinkMarkView, withCopiedCmsLinkAddresses } from './link-presentation';

export const CmsStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.type !== 'mark' || extension.name !== 'code') return extension;
      return extension.extend({
        excludes(this: { editor?: Editor }): string {
          const extensions = this.editor?.options.extensions;
          return extensions ? resolveExtensions(extensions)
            .filter((item) => item.type === 'mark' && item.name !== 'link')
            .map((item) => item.name).join(' ') : '_';
        },
      });
    });
  },
}).configure({ link: false });

function cmsRefAttribute() {
  return {
    'data-cms-ref': {
      default: null as string | null,
      parseHTML: (element: HTMLElement) => element.getAttribute('data-cms-ref'),
      renderHTML: (attributes: Record<string, unknown>) =>
        attributes['data-cms-ref'] ? { 'data-cms-ref': attributes['data-cms-ref'] } : {},
    },
  };
}

/** Link mark that keeps a CMS reference on the anchor and leaves its text editable. */
export const CmsLink = Link.extend<LinkOptions & { previewBaseUrl?: string }>({
  addAttributes() {
    return { ...this.parent?.(), ...cmsRefAttribute() };
  },
  parseHTML() {
    return [...(this.parent?.() ?? []), { tag: 'a[data-cms-ref]' }];
  },
  renderHTML(props) {
    const { HTMLAttributes } = props;
    return this.parent!({
      ...props,
      HTMLAttributes: HTMLAttributes['data-cms-ref'] && (HTMLAttributes.href === '' || HTMLAttributes.href === '#')
        ? { ...HTMLAttributes, href: null }
        : HTMLAttributes,
    });
  },
  addMarkView() {
    return cmsLinkMarkView;
  },
  addProseMirrorPlugins() {
    const baseUrl = this.options.previewBaseUrl;
    const editor = this.editor;
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        props: {
          transformCopied: (slice) => withCopiedCmsLinkAddresses(editor, slice),
          handleClick(view, pos, event) {
            if (event.button !== 0 || !(event.target instanceof Element)) return false;
            const link = event.target.closest<HTMLAnchorElement>('a[href]');
            if (!link || !view.dom.contains(link)) return false;
            const href = link.getAttribute('href');
            if (!href || href.startsWith('#') || !isAllowedUri(href)) return false;
            let address: string;
            try {
              address = new URL(href, baseUrl ?? link.baseURI).href;
            } catch {
              return false;
            }
            if (view.editable) {
              view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))));
            }
            window.open(address, '_blank', 'noopener,noreferrer');
            return true;
          },
        },
      }),
    ];
  },
});

export const CmsImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...cmsRefAttribute(),
    };
  },
  parseHTML() {
    return [...(this.parent?.() ?? []), { tag: 'img[data-cms-ref]' }];
  },
});

export const CmsYoutube = Youtube.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cmsRefAttribute() };
  },
  parseHTML() {
    return [
      ...(this.parent?.() ?? []),
      {
        tag: 'iframe[data-cms-ref]',
        getAttrs: (element: HTMLElement) => {
          const src = element.getAttribute('src') ?? '';
          if (!src.includes('youtube.com') && !src.includes('youtube-nocookie.com')) return false;
          return { src, 'data-cms-ref': element.getAttribute('data-cms-ref') };
        },
      },
    ];
  },
});

export const CmsVideo = Node.create({
  name: 'cmsVideo',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      src: { default: '' },
      ...cmsRefAttribute(),
    };
  },
  parseHTML: () => [{ tag: 'video' }],
  renderHTML: ({ HTMLAttributes }) => ['video', mergeAttributes(HTMLAttributes, { controls: 'true' })],
});

export const CmsAudio = Node.create({
  name: 'cmsAudio',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      src: { default: '' },
      ...cmsRefAttribute(),
    };
  },
  parseHTML: () => [{ tag: 'audio' }],
  renderHTML: ({ HTMLAttributes }) => ['audio', mergeAttributes(HTMLAttributes, { controls: 'true' })],
});

/** Non-YouTube embed. YouTube iframes stay on the Youtube extension. */
export const CmsEmbed = Node.create({
  name: 'cmsEmbed',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      src: { default: '' },
      media: {
        default: 'video',
        parseHTML: (element: HTMLElement) => element.getAttribute('data-cms-media') === 'audio' ? 'audio' : 'video',
        renderHTML: (attributes: Record<string, unknown>) => attributes.media === 'audio' ? { 'data-cms-media': 'audio' } : {},
      },
      ...cmsRefAttribute(),
    };
  },
  parseHTML: () => [{
    tag: 'iframe',
    getAttrs: (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const src = element.getAttribute('src') ?? '';
      const referenceKey = element.getAttribute('data-cms-ref');
      if (src.includes('youtube.com') || src.includes('youtube-nocookie.com')) return false;
      if (!referenceKey && !isEmbedPlayerUrl(src)) return false;
      return { src, media: element.getAttribute('data-cms-media') === 'audio' ? 'audio' : 'video', 'data-cms-ref': referenceKey };
    },
  }],
  renderHTML: ({ HTMLAttributes }) => ['iframe', mergeAttributes(HTMLAttributes, { title: 'embed' })],
});

/** Collapsible block mapped to a rich-text toggle list item. */
export const CmsToggle = Node.create({
  name: 'cmsToggle',
  group: 'block',
  content: 'paragraph block*',
  parseHTML: () => [{ tag: 'details' }],
  renderHTML: ({ HTMLAttributes }) => ['details', mergeAttributes(HTMLAttributes, { open: '' }), 0],
});

/** Rich-text file block rendered as an editable anchor. */
export const CmsFile = Node.create({
  name: 'cmsFile',
  group: 'block',
  content: 'inline*',
  addAttributes() {
    return {
      href: { default: '' },
      label: { default: '', renderHTML: () => ({}) },
      ...cmsRefAttribute(),
    };
  },
  parseHTML: () => [{ tag: 'a[data-cms-file]' }],
  renderHTML: ({ HTMLAttributes }) => ['a', mergeAttributes(HTMLAttributes, { 'data-cms-file': '' }), 0],
});
