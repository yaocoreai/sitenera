// Shared presentation for file-valued form controls and storage selectors.
import { useState } from 'react';
import {
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
} from 'lucide-react';

import { cn } from '@admin/common/utils/style';
import { mimeTypeEssence } from '@admin/common/utils/mime';

type FileVisualProps = {
  mimeType: string;
  url?: string | null;
  name: string;
  className?: string;
  imageClassName?: string;
  iconClassName?: string;
  sizes?: string;
};

export function getFileTypeIcon(mimeType: string, className?: string) {
  const type = mimeTypeEssence(mimeType);
  
  if (type === 'folder' || type === 'directory') {
    return <Folder className={cn('size-8 text-muted-foreground', className)} />;
  }

  if (type.startsWith('image/')) {
    return <FileImage className={cn('size-8 text-muted-foreground', className)} />;
  }

  if (type.startsWith('video/')) {
    return <FileVideo className={cn('size-8 text-muted-foreground', className)} />;
  }

  if (type.startsWith('audio/')) {
    return <FileAudio className={cn('size-8 text-muted-foreground', className)} />;
  }

  if (
    type.includes('excel')
    || type.includes('spreadsheet')
    || type.includes('csv')
  ) {
    return (
      <FileSpreadsheet
        className={cn('size-8 text-muted-foreground', className)}
      />
    );
  }

  if (
    type.includes('zip')
    || type.includes('rar')
    || type.includes('tar')
    || type.includes('7z')
    || type.includes('archive')
    || type.includes('gzip')
  ) {
    return <FileArchive className={cn('size-8 text-muted-foreground', className)} />;
  }

  if (
    type.includes('pdf')
    || type.includes('text')
    || type.includes('word')
    || type.includes('document')
    || type.includes('powerpoint')
    || type.includes('presentation')
  ) {
    return <FileText className={cn('size-8 text-muted-foreground', className)} />;
  }

  return <File className={cn('size-8 text-muted-foreground', className)} />;
}

export function FolderVisual({ className }: { className?: string }) {
  return (
    <Folder className={cn('text-muted-foreground', className)} />
  );
}

export function FileVisual({
  mimeType,
  url,
  name,
  className,
  imageClassName,
  iconClassName,
  sizes = '(max-width: 640px) 96px, 160px',
}: FileVisualProps) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const type = mimeTypeEssence(mimeType);
  if (type.startsWith('image/') && url && failedUrl !== url) {
    return (
      <div className={cn('relative h-full w-full', className)}>
        <img
          src={url}
          alt={name}
          sizes={sizes}
          referrerPolicy='no-referrer'
          className={cn('absolute inset-0 h-full w-full object-cover', imageClassName)}
          onError={() => setFailedUrl(url)}
        />
      </div>
    );
  }

  return (
    <div className={cn('flex h-full w-full items-center justify-center', className)}>
      {getFileTypeIcon(mimeType, iconClassName)}
    </div>
  );
}
