import type { PickerGuard } from "@admin/common/agent/picker";
import type { ComponentType } from 'react';

type EditorAssetType = 'file' | 'image' | 'audio' | 'video';

export interface TiptapToolbarAction {
  label: string;
  icon: ComponentType;
  disabled?: boolean;
  run: () => void | Promise<void>;
}

export interface TiptapEditorFile {
  name: string;
  type: 'file' | 'image' | 'media' | 'audio';
  url: string;
  referenceKey?: string;
  referenceType?: EditorAssetType;
}

export type TiptapEditorLink = {
  title: string;
  url: string;
  referenceKey?: string;
  target?: '_self' | '_blank';
};

export interface TiptapEditorProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  height?: number;
  /** Stretch the editor to the parent height instead of a fixed pixel height. */
  fill?: boolean;
  placeholder?: string;
  selectFile?: (type: TiptapEditorFile['type'], current?: PickerGuard) => Promise<TiptapEditorFile | null>;
  selectLink?: (current?: TiptapEditorLink, isCurrent?: PickerGuard) => Promise<TiptapEditorLink | null>;
}
