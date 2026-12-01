import type { Editor } from '@tiptap/react';
import { getTextSerializersFromSchema } from '@tiptap/core';
import { useEffect, useState } from 'react';

import { t } from '@admin/common/i18n';
import { adjustedTextCount, plainTextCount } from './text-count';

export function EditorTextCount({ editor }: { editor: Editor }) {
  const [count, setCount] = useState(() => plainTextCount(editor.state.doc, getTextSerializersFromSchema(editor.schema)));

  useEffect(() => {
    const serializers = getTextSerializersFromSchema(editor.schema);
    setCount(plainTextCount(editor.state.doc, serializers));
    const update = ({ transaction }: { transaction: Parameters<typeof adjustedTextCount>[1] }) => {
      setCount((current) => adjustedTextCount(current, transaction, serializers));
    };
    editor.on('transaction', update);
    return () => {
      editor.off('transaction', update);
    };
  }, [editor]);

  return (
    <div className="flex shrink-0 justify-end border-t px-3 py-1">
      <span className="text-xs tabular-nums text-muted-foreground">
        {t('{count} characters', { count })}
      </span>
    </div>
  );
}
