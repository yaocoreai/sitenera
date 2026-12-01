import type { Extension } from '@codemirror/state';

export async function loadCodeMirrorLanguage(language: string): Promise<Extension> {
  switch (language.toLowerCase()) {
    case 'css': return (await import('@codemirror/lang-css')).css();
    case 'html': return (await import('@codemirror/lang-html')).html();
    case 'javascript':
    case 'jsx': return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'typescript':
    case 'tsx': return (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true });
    case 'json': return (await import('@codemirror/lang-json')).json();
    case 'markdown':
    case 'md': return (await import('@codemirror/lang-markdown')).markdown();
    default: return [];
  }
}
