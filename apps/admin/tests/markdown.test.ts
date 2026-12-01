import assert from 'node:assert/strict';
import test from 'node:test';
import { markdownHtml } from '../src/common/editor/markdown/html.ts';
import { isMarkdownLinkHref, markdownLinkSnippet } from '../src/common/editor/markdown/link.ts';
import { markdownReferenceKeys, stripMarkdownAssetTokens } from '../src/common/editor/markdown/assets.ts';
import { planMarkdownLinks } from '../src/common/editor/markdown/link-selection.ts';
import { renderMarkdownDiagrams } from '../src/common/editor/markdown/diagrams.ts';
import { markdownHtml as themeMarkdownHtml } from '../../../packages/platform/theme/ui/markdown.ts';
import { renderMarkdownDiagrams as themeMarkdownDiagrams } from '../../../packages/platform/theme/ui/markdown-diagrams.ts';
import { JSDOM } from 'jsdom';
import { validateValueTypeNode, validateValueTypeValue } from '../../../packages/service/features/cms/value/types.ts';
import { cmsFieldType } from '../../../packages/service/features/cms/type-registry.ts';
import { isCmsLocalizableValueType } from '../../../packages/service/features/cms/contract/localizable-types.ts';
import { manifestPropertyTypes } from '../../../packages/service/features/cms/contract/manifest-rules.ts';
import { normalizeSettingValue } from '../src/features/cms/theme/data/settings.ts';
import { markdownPreviewKind, preparedMarkdownReferenceKeys, sanitizeMarkdownDocument } from '../src/features/cms/form/editor-document.ts';
import { validateCmsSettingValues } from '../src/features/cms/form/validation.ts';
import { collectRefs } from '../../../packages/service/features/cms/page/ref-scan.ts';

const source = '# Document\n\n| Name | Status |\n| --- | --- |\n| CMS | Ready |\n\n- [x] Done\n\n```mermaid\nsequenceDiagram\n Alice->>Bob: Hello\n```';
const markdownDocument = (content: string, references: readonly { key: string; reference: string; id: string }[] = []) => ({ kind: 'markdown' as const, content, references });

test('Markdown preserves source through CMS validation and editor normalization', () => {
  const stored = markdownDocument(source);
  validateValueTypeNode({ type: 'markdown', locale: true }, 'content');
  assert.equal(validateValueTypeValue({ type: 'markdown' }, stored), true);
  assert.equal(validateValueTypeValue({ type: 'html' }, stored), false);
  assert.equal(validateValueTypeValue({ type: 'markdown' }, source), false);
  assert.equal(validateValueTypeValue({ type: 'markdown' }, { content: source, references: [] }), false);
  assert.equal(validateValueTypeValue({ type: 'markdown' }, markdownDocument('')), true);
  assert.equal(isCmsLocalizableValueType('markdown'), true);
  assert.equal(manifestPropertyTypes.has('markdown'), true);
  const provider = cmsFieldType('markdown');
  assert.equal(provider.storage, 'json');
  assert.equal(provider.localizable, true);
  assert.equal(provider.plainText?.(markdownDocument('Intro\n\n![Cover](cms-ref:image-1)\n\nTail')), 'Intro\n\n \n\nTail');
  assert.equal(provider.plainText?.(markdownDocument('[Spec][spec]\n\n[spec]: cms-ref:file-1')), '[Spec][spec]\n\n ');
  assert.equal(provider.plainText?.(markdownDocument('<cms-ref:file-1>')), ' ');
  assert.equal(provider.plainText?.(markdownDocument('see cms-ref:file-1')), 'see cms-ref:file-1');
  assert.equal(provider.plainText?.(markdownDocument('```\ncms-ref:file-1\n```')), '```\ncms-ref:file-1\n```');
  assert.equal(provider.plainText?.(markdownDocument('See [^1]\n\n[^1]: ![Cover](cms-ref:image-1)')).includes('cms-ref:image-1'), false);
  assert.equal(cmsFieldType('object').plainText?.({ body: markdownDocument('Intro\n\n![Cover](cms-ref:image-1)\n\nTail') }), 'Intro\n\n \n\nTail');
  assert.equal(cmsFieldType('object').plainText?.({ body: markdownDocument('see cms-ref:file-1') }), 'see cms-ref:file-1');
  assert.equal(cmsFieldType('array').plainText?.([markdownDocument('```\ncms-ref:file-1\n```')]), '```\ncms-ref:file-1\n```');
  assert.equal(stripMarkdownAssetTokens('[Spec][spec]\n\n[spec]: cms-ref:file-1'), '[Spec][spec]\n\n ');
  assert.equal(stripMarkdownAssetTokens('<cms-ref:file-1>'), ' ');
  assert.equal(stripMarkdownAssetTokens('see cms-ref:file-1'), 'see cms-ref:file-1');
  const field = { id: 'content', label: 'Content', type: 'markdown' as const, default: markdownDocument('') };
  assert.deepEqual({ ...normalizeSettingValue(field, stored) }, stored);
  assert.deepEqual({ ...normalizeSettingValue(field, markdownDocument('Hello', [{ key: 'image-unused', reference: 'asset.image', id: 'asset-1' }])) }, markdownDocument('Hello'));
});

test('Markdown renders GFM while preserving Mermaid as inert source for hydration', () => {
  for (const render of [markdownHtml, themeMarkdownHtml]) {
    const html = render(source);
    assert.match(html, /<h1>Document<\/h1>/);
    assert.match(html, /<table>/);
    assert.match(html, /type="checkbox"/);
    assert.match(html, /class="language-mermaid"/);
    assert.equal(new JSDOM(html).window.document.querySelector('code')!.textContent, 'sequenceDiagram\n Alice->>Bob: Hello\n');
    assert.equal(render(null), '');
  }
});

test('Markdown excludes HTML, unsafe URLs and executable MDX', () => {
  for (const render of [markdownHtml, themeMarkdownHtml]) {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[Bad](javascript:alert%281%29)\n\n![Bad](data:text/html,test)\n\n<Component />');
    assert.doesNotMatch(html, /<script|onerror|javascript:|data:text|<Component/);
    assert.match(render('[Docs](/docs)\n\n![Photo](https://example.com/a.png)'), /href="\/docs"/);
  }
});

test('Diagram size failures preserve readable source and report locally', async () => {
  const dom = new JSDOM('<div id="root"><pre><code class="language-mermaid"></code></pre><p>Other content</p></div>');
  const root = dom.window.document.getElementById('root')!;
  root.querySelector('code')!.textContent = 'x'.repeat(50001);
  const original = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    for (const renderDiagrams of [renderMarkdownDiagrams, themeMarkdownDiagrams]) {
      root.querySelector('[role="status"]')?.remove();
      await renderDiagrams(root);
      assert.match(root.querySelector('[role="status"]')!.textContent!, /50,000/);
      assert.equal(root.querySelector('code')!.textContent!.length, 50001);
      await renderDiagrams(root);
      assert.equal(root.querySelectorAll('[role="status"]').length, 1);
      const controller = new AbortController();
      controller.abort();
      await renderDiagrams(root, controller.signal);
    }
    assert.equal(root.querySelectorAll('[role="status"]').length, 1);
  } finally {
    globalThis.document = original;
    dom.window.close();
  }
});

test('Markdown Meta persists and updates the exact source through the database', async () => {
  const { createSqliteDatabase, loadSqliteConstructor } = await import('../../../packages/platform/database/sqlite.ts');
  const { renderSqlSchema } = await import('@platform/database/schema-sql.ts');
  const { applicationDatabaseSchema } = await import('../../../database/schema.ts');
  const { createCmsSiteService } = await import('../../../packages/service/features/cms/site/service.ts');
  const { installSiteFieldsFixture } = await import('../../sitenera/tests/cms-entity-fixture.ts');
  const { readSiteFields, saveSiteFields, syncSiteFieldsTranslation } = await import('../../../packages/service/features/cms/site/fields.ts');
  const { createTranslationService } = await import('../../../packages/service/common/translation/service.ts');
  const { readFields, presentFields, overlayLocalizedFields } = await import('../../../packages/service/features/cms/page/fields.ts');
  const { adaptPublicPayload } = await import('../../../packages/platform/theme/adapt.ts');
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(':memory:', Sqlite);
  database.execute(renderSqlSchema(applicationDatabaseSchema));
  try {
    const cached = new Map<string, string>();
    const translation = createTranslationService({ database, cache: {
      async get(key) { return cached.get(key) ?? null; },
      async put(key, value) { cached.set(key, value); },
      async delete(key) { cached.delete(key); },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async list() { return [...cached.keys()]; },
    } });
    const site = await createCmsSiteService(database, async () => translation).create({ defaultLocale: 'en', supportedLocales: ['en', 'zh'], defaultCurrency: 'usd' });
    const config = await installSiteFieldsFixture(database, [{ key: 'document', type: 'markdown', locale: true }, { key: 'title', type: 'text' }]);
    const exactSource = '\n    indented code\n\n' + source + '\n\n';
    const exactDocument = markdownDocument(exactSource);
    const saved = await saveSiteFields(database, { expectedRevision: config.version, values: { document: exactDocument } });
    assert.deepEqual((await readSiteFields(database))?.snapshot.fields.document, exactDocument);
    const updatedSource = exactSource + 'Line with hard break  \nNext line.\n';
    const updatedDocument = markdownDocument(updatedSource);
    const updated = await saveSiteFields(database, { expectedRevision: saved.revision, values: { document: updatedDocument } });
    assert.deepEqual((await readSiteFields(database))?.snapshot.fields.document, updatedDocument);
    await assert.rejects(() => saveSiteFields(database, { expectedRevision: updated.revision, values: { document: updatedSource } }), /markdown|document|invalid/i);
    const owners = [{ ownerId: site.id, scope: 'site' }] as const;
    const fields = await readFields(database, owners);
    assert.deepEqual(presentFields(fields).site?.document, updatedDocument);
    const payload = adaptPublicPayload({ kind: 'page', fields: presentFields(fields) } as Parameters<typeof adaptPublicPayload>[0]);
    assert.equal(payload.kind, 'page');
    if (payload.kind !== 'page') throw new Error('Expected a page');
    assert.deepEqual(payload.site.fields.document, updatedDocument);
    assert.match(themeMarkdownHtml(payload.site.fields.document), /<pre><code>indented code/);
    assert.match(themeMarkdownHtml(payload.site.fields.document), /Line with hard break<br>/);
    assert.match(markdownHtml(payload.site.fields.document), /<pre><code>indented code/);

    const translatedSource = '\n    translated code\n\n# \u6587\u6863\n\n\u5185\u5bb9\u3002\n\n';
    const translatedDocument = markdownDocument(translatedSource);
    await syncSiteFieldsTranslation(database, translation);
    const key = `cms.field.owner.site.${site.id}`;
    const current = await translation.readSource(key);
    assert.ok(current);
    await translation.put({ key, locale: 'zh', sourceVersion: current.version, origin: 'translated', value: { document: { content: translatedSource } } });
    const localizedFields = await readFields(database, owners);
    assert.equal(await overlayLocalizedFields(database, translation, { siteId: site.id, defaultLocale: 'en', supportedLocales: ['en', 'zh'] }, 'zh', localizedFields), true);
    assert.deepEqual(presentFields(localizedFields).site?.document, translatedDocument);
    assert.deepEqual(localizedFields[0]?.source, updatedDocument);
    assert.match(themeMarkdownHtml(presentFields(localizedFields).site?.document), /<h1[^>]*>\u6587\u6863/);

  } finally {
    database.close();
  }
});

test('Markdown preview resolves URLs against the public document and keeps anchors and sanitization', () => {
  const input = '[Root](/docs)\n\n[Relative](next)\n\n[Footnote](#note)\n\n![Photo](./image.png)\n\n[Unsafe](javascript:alert%281%29)';
  const doc = new JSDOM(markdownHtml(input, { baseUrl: 'https://example.com/articles/current/' })).window.document;
  assert.deepEqual([...doc.querySelectorAll('a')].map((link) => link.getAttribute('href')), [
    'https://example.com/docs', 'https://example.com/articles/current/next', '#note', null,
  ]);
  assert.equal(doc.querySelector('img')!.getAttribute('src'), 'https://example.com/articles/current/image.png');
  assert.match(markdownHtml(input), /href="\/docs"/);
});

test('Markdown link insertion preserves its label and destination in both renderers', () => {
  const label = 'Read [API] <docs> & notes';
  const href = '/docs/spec(v2)?q=a b&mode=read';
  const snippet = markdownLinkSnippet(label, href);
  const baseUrl = 'https://example.com/';
  assert.equal(markdownLinkSnippet('Docs', '/docs'), '[Docs](/docs)');
  for (const render of [markdownHtml, themeMarkdownHtml]) {
    const { window } = new JSDOM(render(`Before ${snippet} after`, { baseUrl }));
    const link = window.document.querySelector('a');
    assert.equal(link?.textContent, label);
    assert.equal(link?.getAttribute('href'), new URL(href, baseUrl).href);
    assert.equal(window.document.body.textContent, `Before ${label} after`);
    window.close();
    assert.match(render(markdownLinkSnippet('Docs', 'HTTPS://example.com/docs')), /href="https:\/\/example\.com\/docs"/);
  }
  for (const value of [href, '#section', 'https://example.com', 'mailto:team@example.com']) {
    assert.equal(isMarkdownLinkHref(value), true);
  }
  for (const value of ['', 'javascript:alert(1)', 'data:text/html,unsafe', 'bad\nurl', 'bad\0url']) {
    assert.equal(isMarkdownLinkHref(value), false);
  }
});

test('CMS Markdown links edit only the destination and resolve module and asset links after saving', () => {
  const content = 'Read [**the guide**](cms-ref:link-guide) and [Contact](cms-ref:link-contact). [Missing](cms-ref:link-missing)';
  const selection = content.indexOf('the guide');
  const plan = planMarkdownLinks(content, { from: selection, to: selection + 3 });
  assert.equal(plan.referenceKey, 'link-guide');
  const [destination] = plan.edits;
  assert.equal(content.slice(destination.from, destination.to), 'cms-ref:link-guide');
  assert.equal(planMarkdownLinks(content, { from: 0, to: selection }).referenceKey, undefined);
  assert.equal(planMarkdownLinks(`\`${content}\``, { from: selection, to: selection }).edits.length, 0);
  for (const source of ['[Docs](/docs(v2) "Guide")', '[Docs](</docs(v2)> "Guide")']) {
    const inlinePlan = planMarkdownLinks(source, { from: 2, to: 2 });
    assert.equal(inlinePlan.referenceKey, undefined);
    const [inline] = inlinePlan.edits;
    assert.equal(source.slice(inline.from, inline.to), '/docs(v2)');
  }
  assert.equal(
    content.slice(0, destination.from) + 'cms-ref:link-new' + content.slice(destination.to),
    content.replace('cms-ref:link-guide', 'cms-ref:link-new'),
  );
  const references = [
    { key: 'link-guide', type: 'link', value: { reference: 'module.docs', id: 'guide', target: '_blank' } },
    { key: 'link-contact', type: 'link', value: { reference: 'asset.link', id: 'contact', target: '_self' } },
    { key: 'link-missing', type: 'link', value: { reference: 'module.docs', id: 'missing', target: '_self' } },
  ] as const;
  const document = sanitizeMarkdownDocument({ kind: 'markdown', content, references: [...references] });
  assert.deepEqual(document.references, references);
  assert.equal(validateValueTypeValue({ type: 'markdown' }, document), true);
  assert.deepEqual(collectRefs([document], () => true), references.map(({ value }) => ({ reference: value.reference, id: value.id })));
  const summary = 'Read **the guide** and Contact. Missing';
  assert.equal(stripMarkdownAssetTokens(content), summary);
  assert.equal(cmsFieldType('markdown').plainText?.(document), summary);

  const preview = markdownHtml(document, { assets: new Map([
    ['link-guide', { kind: 'link', url: 'https://site.example/docs/guide', target: '_blank' }],
    ['link-contact', { kind: 'link', url: 'https://example.com/contact' }],
    ['link-missing', { kind: 'link', url: 'javascript:alert(1)' }],
  ]) });
  const publicHtml = themeMarkdownHtml(document, { payload: {
    locale: { code: 'zh', prefixed: true },
    refs: {
      module: { docs: [{ id: 'guide', moduleKey: 'docs', path: '/docs/guide', fields: {} }] },
      asset: { link: [{ id: 'contact', url: 'https://example.com/contact', title: 'Other label' }] },
    },
  } as never });
  for (const [html, href] of [[preview, 'https://site.example/docs/guide'], [publicHtml, '/zh/docs/guide']]) {
    const { window } = new JSDOM(html);
    const [guide, contact, missing] = window.document.querySelectorAll('a');
    assert.equal(guide?.getAttribute('href'), href);
    assert.equal(guide?.querySelector('strong')?.textContent, 'the guide');
    assert.equal(guide?.target, '_blank');
    assert.equal(guide?.rel, 'noopener noreferrer');
    assert.equal(contact?.getAttribute('href'), 'https://example.com/contact');
    assert.equal(contact?.textContent, 'Contact');
    assert.equal(contact?.target, '');
    assert.equal(missing, undefined);
    assert.match(window.document.body.textContent, /Missing/);
    assert.doesNotMatch(html, /cms-ref|javascript:/);
    window.close();
  }
});

test('Markdown link edits preserve paragraphs, reference uses, and autolink labels', () => {
  const apply = (source: string, from: number, to: number) => {
    const { edits } = planMarkdownLinks(source, { from, to });
    return edits.reduceRight((text, edit) => text.slice(0, edit.from) + edit.write('/new', 'New') + text.slice(edit.to), source);
  };
  const reference = '[**Guide**][docs] and [other][docs]\n\n[docs]: /guide "Details"';
  assert.equal(apply(reference, 5, 5), '[**Guide**](/new "Details") and [other][docs]\n\n[docs]: /guide "Details"');
  assert.equal(apply('[Guide][]\n\n[Guide]: /guide', 2, 2), '[Guide](/new)\n\n[Guide]: /guide');
  assert.equal(apply('[Guide]\n\n[Guide]: /guide', 2, 2), '[Guide](/new)\n\n[Guide]: /guide');
  assert.equal(apply('<https://example.com/guide>', 8, 8), '[https://example.com/guide](/new)');
  assert.equal(apply('https://example.com/guide', 8, 8), '[https://example.com/guide](/new)');
  assert.equal(apply('<help@example.com>', 8, 8), '[help@example.com](/new)');
  assert.equal(apply('[`command`](/old)', 4, 4), '[`command`](/new)');

  const blocks = '# First\n\nSecond [old](/old) tail\n\n> **Third**\n> soft break\n\n```txt\nCode\n```';
  const linked = apply(blocks, 0, blocks.length);
  assert.match(linked, /^# \[First\]\(\/new\)\n\n\[Second\]\(\/new\) \[old\]\(\/new\) \[tail\]\(\/new\)/);
  assert.match(linked, /\n\n```txt\nCode\n```$/);
  const { window } = new JSDOM(markdownHtml(linked));
  assert.equal(window.document.querySelector('h1 a')?.textContent, 'First');
  assert.equal(window.document.querySelector('blockquote a strong')?.textContent, 'Third');
  assert.equal(window.document.querySelector('blockquote a')?.textContent, 'Third\nsoft break');
  assert.equal(window.document.querySelector('code')?.textContent, 'Code\n');
  window.close();
});

test('Markdown link edits leave partially selected formatting, escapes, and footnotes intact', () => {
  const cases = [
    { source: 'Read **Docs now** please', from: 5, to: 11, expected: ['Docs'] },
    { source: 'Read **Docs now** please', from: 9, to: 21, expected: ['cs now', 'ple'] },
    { source: 'A ***deep word*** after', from: 3, to: 11, expected: ['deep w'] },
    { source: 'A \\[literal\\] target', from: 0, to: 3, expected: ['A'] },
    { source: 'one &amp; two', from: 0, to: 7, expected: ['one'] },
    { source: 'Read `Docs` now', from: 6, to: 10, expected: ['Docs'] },
    { source: 'Read `` a`b `` now', from: 8, to: 11, expected: ['a`b'] },
    { source: 'Read `Docs` now', from: 6, to: 8, expected: [] },
    { source: 'Before [^note] after\n\n[^note]: A note', from: 0, to: 20, expected: ['Before', 'after'] },
  ];
  for (const { source, from, to, expected } of cases) {
    const { edits } = planMarkdownLinks(source, { from, to });
    const linked = edits.reduceRight((text, edit) =>
      text.slice(0, edit.from) + edit.write('/new', 'New') + text.slice(edit.to), source);
    for (const render of [markdownHtml, themeMarkdownHtml]) {
      const { window } = new JSDOM();
      const body = window.document.body;
      body.innerHTML = render(source);
      const before = body.innerHTML;
      body.innerHTML = render(linked);
      const inserted = [...body.querySelectorAll('a[href="/new"]')];
      assert.deepEqual(inserted.map((link) => link.textContent), expected);
      for (const link of inserted) link.replaceWith(...link.childNodes);
      assert.equal(body.innerHTML, before);
      window.close();
    }
  }
  assert.equal(planMarkdownLinks('one &amp; two', { from: 6, to: 6 }).edits.length, 0);
});

test('Markdown localized nested values and theme settings preserve whitespace', async () => {
  const { projectTranslatableValue, mergeTranslatableValue } = await import('../../../packages/service/features/cms/field/owner-translation.ts');
  const { projectThemeContent, mergeThemeTranslation } = await import('../../../packages/service/features/cms/theme/content-translation.ts');
  const original = markdownDocument('\n    code\n\n# Original\n\n');
  const translated = '\n    code\n\n# Translated\n\n';
  const schema = { type: 'object', fields: [{ key: 'body', type: 'markdown', locale: true }] } as const;
  assert.deepEqual({ ...normalizeSettingValue({ id: 'body', type: 'markdown', label: 'Body', default: markdownDocument('') }, original) }, original);
  assert.deepEqual(projectTranslatableValue('object', schema, { body: original }), { body: { content: original.content } });
  assert.deepEqual(mergeTranslatableValue('object', schema, { body: original }, { body: { content: translated } }), { body: { ...original, content: translated } });
  const content = { settings: { body: original } };
  const projection = projectThemeContent(content, { settings: [{ id: 'body', type: 'markdown', locale: true }], messages: {} }, new Map());
  assert.deepEqual(projection, { settings: { body: { content: original.content } } });
  assert.deepEqual(mergeThemeTranslation(content, { settings: { body: { content: translated } } }), { settings: { body: { ...original, content: translated } } });
});

test('Markdown asset references render media and drop unresolved keys', () => {
  const image = 'image-11111111-1111-4111-8111-111111111111';
  const video = 'video-22222222-2222-4222-8222-222222222222';
  const clip = 'video-55555555-5555-4555-8555-555555555555';
  const audio = 'audio-33333333-3333-4333-8333-333333333333';
  const track = 'audio-66666666-6666-4666-8666-666666666666';
  const cloud = 'audio-77777777-7777-4777-8777-777777777777';
  const file = 'file-44444444-4444-4444-8444-444444444444';
  const input = `![Cover](cms-ref:${image})\n\n![Film](cms-ref:${video})\n\n![Clip](cms-ref:${clip})\n\n![Take](cms-ref:${audio})\n\n![Song](cms-ref:${track})\n\n![Cloud](cms-ref:${cloud})\n\n[Spec](cms-ref:${file})\n\n![Missing](cms-ref:image-missing)\n\n![Photo](https://example.com/a.png)`;
  const assets = new Map([
    [image, { url: 'https://cdn.example.com/cover.png', kind: 'image' as const, alt: 'Cover alt' }],
    [video, { url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', kind: 'video' as const, name: 'Film' }],
    [clip, { url: 'https://cdn.example.com/clip.mp4', kind: 'video' as const, poster: 'https://cdn.example.com/cover.jpg' }],
    [audio, { url: 'https://cdn.example.com/take.mp3', kind: 'audio' as const }],
    [track, { url: 'https://open.spotify.com/embed/track/abcDEF123456', kind: 'audio' as const }],
    [cloud, { url: 'https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F123', kind: 'audio' as const }],
    [file, { url: '/_/files/spec.pdf', kind: 'file' as const }],
    ['video-mismatched', { url: 'https://cdn.example.com/cover.png', kind: 'image' as const }],
  ]);
  for (const render of [markdownHtml, themeMarkdownHtml]) {
    const html = render(input, { assets });
    assert.match(html, /src="https:\/\/cdn\.example\.com\/cover\.png"/);
    assert.match(html, /alt="Cover alt"/);
    assert.match(html, /<iframe[^>]+src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/);
    assert.match(html, /<(?:video|source)[^>]+src="https:\/\/cdn\.example\.com\/clip\.mp4"/);
    if (render === themeMarkdownHtml) assert.match(html, /poster="https:\/\/cdn\.example\.com\/cover\.jpg"/);
    assert.match(html, /<(?:audio|source)[^>]+src="https:\/\/cdn\.example\.com\/take\.mp3"/);
    assert.match(html, /<iframe[^>]+src="https:\/\/open\.spotify\.com\/embed\/track\/abcDEF123456"/);
    assert.match(html, /<iframe[^>]+src="https:\/\/w\.soundcloud\.com\/player\/\?url=https%3A%2F%2Fapi\.soundcloud\.com%2Ftracks%2F123"/);
    assert.match(html, /href="\/_\/files\/spec\.pdf"/);
    assert.match(html, />Spec</);
    assert.match(html, /src="https:\/\/example\.com\/a\.png"/);
    assert.doesNotMatch(html, /cms-ref|image-missing|<script/);
    assert.doesNotMatch(html, /<p><\/p>/);
    assert.equal(render("![Missing](cms-ref:image-missing)", { assets }), "");
    assert.equal(render("- ![Missing](cms-ref:image-missing)", { assets }), "");
    assert.equal(render("> ![Missing](cms-ref:image-missing)", { assets }), "");
    assert.equal(render("# ![Missing](cms-ref:image-missing)", { assets }), "");
    assert.match(render("- Keep ![Missing](cms-ref:image-missing)", { assets }), /<li>Keep <\/li>/);
    assert.match(render("Hello ![Missing](cms-ref:image-missing)", { assets }), /<p>Hello <\/p>/);
    const linkedFile = render(`<cms-ref:${file}>`, { assets });
    assert.match(linkedFile, /href="\/_\/files\/spec\.pdf"/);
    assert.doesNotMatch(linkedFile, /cms-ref/);
    assert.match(render(`[](cms-ref:${file})`, { assets }), /href="\/_\/files\/spec\.pdf"/);
    assert.match(render(`[](cms-ref:${file})`, { assets }), />file</);
    const nested = `[![Cover](cms-ref:${image})](cms-ref:${file})`;
    const nestedHtml = render(nested, { assets });
    assert.match(nestedHtml, /href="\/_\/files\/spec\.pdf"/);
    assert.match(nestedHtml, /src="https:\/\/cdn\.example\.com\/cover\.png"/);
    assert.doesNotMatch(html, /<p>[^<]*<iframe|<p>[^<]*<video|<p>[^<]*<audio/);
    const around = render(`Before ![Film](cms-ref:${video}) after`, { assets });
    assert.match(around, /<p>Before <\/p><iframe/);
    assert.match(around, /<\/iframe><p> after<\/p>/);
    assert.doesNotMatch(render('<video src="https://cdn.example.com/raw.mp4"></video>', { assets }), /<video|<iframe/);
  }
  const document = markdownDocument(`![Film](cms-ref:${video})\n\n![Wrong](cms-ref:video-mismatched)`, [
    { key: video, reference: 'asset.video', id: 'asset-video' },
    { key: 'video-mismatched', reference: 'asset.image', id: 'asset-image' },
  ]);
  const payload = { refs: { asset: {
    video: [{ id: 'asset-video', url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', alt: 'Film', contentType: '' }],
    image: [{ id: 'asset-image', url: 'https://cdn.example.com/cover.png', alt: 'Cover', contentType: '' }],
  } } };
  const rendered = themeMarkdownHtml(document, { payload: payload as never });
  assert.match(rendered, /<iframe/);
  assert.doesNotMatch(rendered, /video-mismatched|cover\.png/);
  assert.doesNotMatch(themeMarkdownHtml(`![Wrong](cms-ref:video-mismatched)`, { assets }), /cover\.png|<video|<iframe/);
  assert.equal(markdownPreviewKind({ key: video, reference: 'asset.image' }, 'video'), undefined);
  assert.equal(markdownPreviewKind({ key: video, reference: 'asset.video' }, 'image'), undefined);
  assert.equal(markdownPreviewKind({ key: video, reference: 'asset.video' }, 'video'), 'video');
  assert.equal(markdownPreviewKind({ key: file, reference: 'asset.file' }, 'image'), 'file');
  assert.equal(markdownPreviewKind({ key: file, reference: 'asset.file' }, 'video'), 'file');
  assert.equal(markdownPreviewKind({ key: file, reference: 'asset.file' }, 'link'), undefined);
  const referenceField = { id: 'body', type: 'markdown' as const, label: 'Body' };
  assert.deepEqual(validateCmsSettingValues([referenceField], { body: markdownDocument('```\ncms-ref:' + file + '\n```') }), []);
  assert.deepEqual(validateCmsSettingValues([referenceField], { body: markdownDocument('see cms-ref:' + file) }), []);
  assert.equal(validateCmsSettingValues([referenceField], { body: markdownDocument(`[Spec](cms-ref:${file})`) }).some((issue) => issue.type === 'references'), true);
  const dangling = sanitizeMarkdownDocument(markdownDocument(`[Spec](cms-ref:${file})`));
  assert.equal(preparedMarkdownReferenceKeys(dangling), undefined);
  assert.equal(validateCmsSettingValues([referenceField], { body: dangling }).some((issue) => issue.type === 'references'), true);
  assert.deepEqual(sanitizeMarkdownDocument(markdownDocument('```\ncms-ref:' + file + '\n```', [{ key: file, reference: 'asset.file', id: 'asset-file' }])).references, []);
  const plain = markdownDocument('# Hello');
  const stored = sanitizeMarkdownDocument(plain);
  assert.equal(stored.content, plain.content);
  assert.equal(stored.references, plain.references);
  assert.equal(sanitizeMarkdownDocument(stored), stored);
  assert.equal(markdownReferenceKeys("# Hello").size, 0);
  assert.deepEqual([...markdownReferenceKeys(`[![Cover](cms-ref:${image})](cms-ref:${file})`)].sort(), [file, image].sort());
  const footnote = `See [^1]\n\n[^1]: ![Cover](cms-ref:${image})`;
  assert.deepEqual([...markdownReferenceKeys(footnote)], [image]);
  assert.equal(stripMarkdownAssetTokens(footnote).includes(`cms-ref:${image}`), false);
  const kept = sanitizeMarkdownDocument(markdownDocument(footnote, [{ key: image, reference: 'asset.image', id: 'asset-image' }]));
  assert.deepEqual(kept.references.map((item) => item.key), [image]);
  assert.deepEqual([...(preparedMarkdownReferenceKeys(kept) ?? [])], [image]);
  assert.deepEqual(validateCmsSettingValues([referenceField], { body: kept }), []);
  assert.deepEqual([...markdownReferenceKeys(`See [^1]\n\n[^1]: see cms-ref:${file}`)], []);
});

test('Markdown footnote links and ARIA references resolve after sanitization', () => {
  const input = 'Text[^a]\n\n[^a]: A note.';
  for (const options of [undefined, { idPrefix: 'first-' }, { idPrefix: 'second-', baseUrl: 'https://example.com/docs/' }]) {
    const doc = new JSDOM(markdownHtml(input, options)).window.document;
    for (const link of doc.querySelectorAll('a[href^="#"]')) {
      assert.ok(doc.getElementById(link.getAttribute('href')!.slice(1)), link.outerHTML);
      const description = link.getAttribute('aria-describedby');
      if (description) assert.ok(doc.getElementById(description));
    }
  }
  const combined = new JSDOM(markdownHtml(input, { idPrefix: 'first-' }) + markdownHtml(input, { idPrefix: 'second-' })).window.document;
  const ids = [...combined.querySelectorAll('[id]')].map((element) => element.id);
  assert.equal(new Set(ids).size, ids.length);
});
