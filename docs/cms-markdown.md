# Markdown Content

## Description

The CMS `markdown` type stores Markdown source and asset references for theme settings, meta properties, and nested fields, with per-language editing. The Admin editor provides source editing, asset insertion, preview, expanded editing, and syntax help.

## How It Works

Admin and Platform implement Markdown rendering independently. Both support CommonMark and GFM, filter raw HTML, and do not execute MDX. Service stores an editor document `{ kind: "markdown", content, references }`, not generated HTML or SVG. `content` is the Markdown source.

Code blocks marked `mermaid` load Mermaid on demand in the browser. Syntax errors retain the source and show a message without affecting other content or saving. Diagrams use strict mode, with limits of 50,000 characters and 500 edges; source is shown when JavaScript is disabled.

## Usage

A theme setting can declare a localizable field:

```ts
{ type: "markdown", id: "content", label: "Content", locale: true, default: { kind: "markdown", content: "# Hello", references: [] } }
```

Themes can use the component with its diagram script:

```astro
---
import Markdown from "@platform/theme/ui/markdown.astro";
---
<Markdown value={section.value("content")} payload={section.payload} class="article-body" />
```

For static HTML only, use `markdownHtml(value, { payload })` from `@platform/theme/ui/markdown.ts`; it does not load the diagram script. Pass different `idPrefix` values when calling it more than once on a page to isolate footnotes; the full component generates prefixes automatically. Passing the page payload resolves asset references in the document to their current URLs. A regular form's `markdown` control still stores a string and does not keep asset references.

## Notes

The editor can insert image, video, audio, and file assets. Source is written as `![label](cms-ref:image-key)`, `![label](cms-ref:video-key)`, `![label](cms-ref:audio-key)`, or `[label](cms-ref:file-key)`, with the asset id stored in `references`. YouTube, Vimeo, Spotify, and SoundCloud remain video or audio assets; preview and public pages render an `iframe` when the resolved address is an embed player, and a media element otherwise. A file renders as the same platform card: a type mark, the name, and the byte size when it is known. Handwritten images and links still store ordinary URLs and do not follow asset updates. Admin preview resolves relative URLs against `SERVICE_ORIGIN` by default; a regular form may set `props.previewBaseUrl` to the page URL. On public pages the browser resolves relative URLs against the page URL. Themes can override text and code fonts with `--markdown-font-family` and `--markdown-font-mono`.

## Entry Points

- `apps/admin/src/common/editor/markdown/`: Admin editor, preview, and diagrams.
- `packages/platform/theme/ui/markdown.ts`: public-site Markdown rendering.
- `packages/platform/theme/ui/markdown.astro`: theme rendering component.
- `packages/service/features/cms/value/behavior.ts`: CMS value validation.
