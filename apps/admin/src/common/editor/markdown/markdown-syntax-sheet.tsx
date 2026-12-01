import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { t } from '@admin/common/i18n';
import { LabelIconTooltip } from '@admin/common/form/label-icon-tooltip';
import { PageSheet } from '@admin/common/shell/page-sheet';
import { Button } from '@admin/common/ui/button';
import { msg } from "@admin/common/i18n";

const examples = [
  {
    title: msg('Headings and paragraphs'),
    description: msg('Use # through ###### for heading levels. Separate paragraphs with a blank line.'),
    source: '# Document title\n\n## Section title\n\nFirst paragraph.\n\nSecond paragraph.',
  },
  {
    title: msg('Text formatting'),
    description: msg('Wrap text with Markdown markers to apply formatting.'),
    source: '**Bold** · *Italic* · ~~Strikethrough~~ · `Inline code`',
  },
  {
    title: msg('Links and images'),
    description: msg('Put the label in square brackets and the URL in parentheses. Images start with !.'),
    source: '[Documentation](https://example.com/docs)\n\n![Image description](https://example.com/image.png)',
  },
  {
    title: msg('Lists and quotes'),
    description: msg('Use - for bullet lists, numbers for ordered lists, and > for quotes. Task lists use checkboxes.'),
    source: '- First item\n- Second item\n\n1. First step\n2. Second step\n\n- [x] Completed task\n- [ ] Pending task\n\n> A quoted paragraph.',
  },
  {
    title: msg('Tables'),
    description: msg('Separate cells with pipes and add a separator row below the headings.'),
    source: '| Feature | Status |\n| --- | --- |\n| Markdown | Ready |\n| Mermaid | Ready |',
  },
  {
    title: msg('Code blocks'),
    description: msg('Wrap code in triple backticks. Add a language name after the opening backticks.'),
    source: '```json\n{ "enabled": true }\n```',
  },
  {
    title: msg('Mermaid diagrams'),
    description: msg('Use a mermaid code block for flowcharts, sequence diagrams, class diagrams, and other Mermaid diagrams. Switch to Preview to render it.'),
    source: '```mermaid\nflowchart LR\n    Draft --> Review --> Published\n```\n\n```mermaid\nsequenceDiagram\n    Editor->>CMS: Save document\n    CMS-->>Editor: Saved\n```\n\n```mermaid\nclassDiagram\n    Document "1" *-- "many" Section\n```',
  },
];

export function MarkdownSyntaxButton() {
  const [open, setOpen] = useState(false);
  const label = t('Markdown syntax');
  return <>
    <LabelIconTooltip label={label}>
      <Button type="button" variant="outline" size="icon-xs" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <BookOpen />
      </Button>
    </LabelIconTooltip>
    <PageSheet open={open} onOpenChange={setOpen} side="left" size="editor" title={label} description={t('Markdown and Mermaid writing guide.')} headerClassName="border-b" bodyClassName="space-y-6 p-4 text-sm">
      {examples.map((example) => <section key={example.title} className="space-y-2">
        <h3 className="font-medium">{t(example.title)}</h3>
        <p className="text-muted-foreground">{t(example.description)}</p>
        <pre className="overflow-x-auto rounded-md border bg-muted/30 p-3 text-xs"><code>{example.source}</code></pre>
      </section>)}
      <p className="text-muted-foreground">{t('Raw HTML is not rendered. Diagram errors appear in Preview and do not prevent saving the Markdown source.')}</p>
    </PageSheet>
  </>;
}
