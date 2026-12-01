import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '@tailwindcss/node';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../../../', import.meta.url));

for (const sheet of ['./apps/admin/src/common/editor/markdown/style.css', './packages/platform/theme/ui/markdown.css']) {
for (const imports of [
  [sheet, 'tailwindcss'],
  ['tailwindcss', sheet],
]) {
  test(`Markdown typography survives CSS import order: ${imports.join(' before ')}`, async () => {
    const compiler = await compile(imports.map((file) => `@import "${file}";`).join('\n'), { base, onDependency() {} });
    const css = compiler.build([]);
    const layers = [...css.matchAll(/@layer\s+([^;{]+)[;{]/g)].flatMap((match) => match[1]!.split(',').map((layer) => layer.trim()));
    const first = [...new Set(layers)];
    assert.ok(first.indexOf('base') < first.indexOf('components'));
    assert.ok(first.indexOf('components') < first.indexOf('utilities'));
    assert.match(css, /\.markdown-content\s/);
    assert.match(css, /--tw-prose-invert-body/);
    assert.match(css, /not-prose/);
    assert.doesNotMatch(css, /@apply\b/);
  });
}
}
