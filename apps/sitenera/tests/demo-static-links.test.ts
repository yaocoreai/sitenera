import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkStaticLinks } from "../../../packages/platform/demo/static-links.mjs";
import { resolveMockMedia } from "../../../packages/platform/demo/media-files.mjs";

test("demo link checks resolve real static pages and report absent navigation or resource targets", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-demo-links-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "catalog"));
  await mkdir(join(directory, "assets"));
  await mkdir(join(directory, "catalog", "detail"));
  await writeFile(join(directory, "assets", "logo.png"), "");
  await writeFile(join(directory, "index.html"), `
    <a href="/catalog?tag=paper#results">Catalog</a>
    <a href="https://external.example/not-in-build">External</a>
    <a href="#site">Fragment</a>
    <link rel="icon" href="/assets/logo.png?v=1">
  `);
  await writeFile(join(directory, "catalog", "detail", "index.html"), "Details");
  await writeFile(join(directory, "catalog", "index.html"), `
    <a href="../">Home</a>
    <a href="/local-only">Missing page</a>
    <img data-eager-src="/assets/missing.webp">
    <source srcset="data:image/svg+xml,%3Csvg%3E 1x, /missing-mobile.webp 2x">
    <source data-srcset="/assets/logo.png, /missing-lazy.webp">
    <img src="/catalog/detail">
    <a href="detail/">Works only with a trailing slash</a>
    <div data-search-href="/missing-search"></div>
  `);

  assert.deepEqual(checkStaticLinks(directory, "https://demo.example"), [
    '/catalog/index.html:3: "/local-only" has no file in the static demo.',
    '/catalog/index.html:4: "/assets/missing.webp" has no file in the static demo.',
    '/catalog/index.html:5: "/missing-mobile.webp" has no file in the static demo.',
    '/catalog/index.html:6: "/missing-lazy.webp" has no file in the static demo.',
    '/catalog/index.html:7: "/catalog/detail" has no file in the static demo.',
    '/catalog/index.html:8: "detail/" has no file when opened at /catalog. Use a root-relative URL.',
    '/catalog/index.html:9: "/missing-search" has no file in the static demo.',
  ]);
});

test("static link checks can include media discovered only in rendered pages", async context => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-demo-media-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "site");
  const mocks = join(directory, "mocks");
  await mkdir(output);
  await mkdir(join(mocks, "assets"), { recursive: true });
  await writeFile(join(directory, "outside.webp"), "outside");
  await symlink(join(directory, "outside.webp"), join(mocks, "assets", "outside.webp"));
  await writeFile(join(mocks, "assets", "\u5c01\u9762 \u56fe.webp"), "local");
  const cover = "/assets/" + encodeURIComponent("\u5c01\u9762 \u56fe.webp");
  await writeFile(join(output, "index.html"), `<img src="${cover}"><img src="${cover}?v=2"><img src="/assets/outside.webp">`);
  const copied: string[] = [];
  const issues = checkStaticLinks(output, "https://demo.example", pathname => {
    const media = resolveMockMedia(mocks, pathname);
    if (!media) return undefined;
    copied.push(media.name);
    return `/assets/${media.name}`;
  });
  assert.deepEqual(copied, ["\u5c01\u9762 \u56fe.webp"]);
  assert.deepEqual(issues, ['/index.html:1: "/assets/outside.webp" has no file in the static demo.']);
});
