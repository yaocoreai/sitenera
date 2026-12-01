import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { TableKit } from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import TextAlign from '@tiptap/extension-text-align';
import { FontSize, TextStyle } from '@tiptap/extension-text-style';

import { CmsAudio, CmsEmbed, CmsFile, CmsImage, CmsLink, CmsStarterKit, CmsToggle, CmsVideo, CmsYoutube } from '@admin/common/editor/tiptap/cms-native';
import { PreservedRichTextBlock } from './preserved-block';

export function richTextExtensions(placeholder = '', previewBaseUrl?: string) {
  return [
    CmsStarterKit,
    CmsLink.configure({ openOnClick: false, defaultProtocol: 'https', previewBaseUrl }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    Highlight.configure({ multicolor: true }),
    CmsImage.configure({ allowBase64: false }),
    CmsYoutube.configure({ controls: true, nocookie: true }),
    CmsVideo,
    CmsAudio,
    CmsEmbed,
    CmsFile,
    CmsToggle,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true } }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Placeholder.configure({ placeholder }),
    PreservedRichTextBlock,
  ];
}
