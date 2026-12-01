import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Database } from "@platform/capability/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { appCms } from "@service/app/cms.ts";
import { collectKnownFieldRefs, collectTypedValueRefs } from "@service/features/cms/page/ref-scan.ts";
import { assetPublicationGenerationKey, resolvePublicRefs } from "@service/features/cms/page/ref-type.ts";
import type { ReferenceEntryReads } from "@service/features/cms/page/record-cache.ts";
import { prefetchReferenceCache } from "@service/features/cms/page/ref-prefetch.ts";

const matches = appCms.types.matches.bind(appCms.types);
const embeds = appCms.types.embeds;

it("prefetches current reference values and discovers new keys without trusting the previous graph", async () => {
  const values = new Map([["entry:shared", "current entry"], ["asset:new", "new asset"]]);
  const requests: string[][] = [];
  const cache: Cache = {
    getManyBatchSize: 256,
    async get(key) { return values.get(key) ?? null; },
    async getMany(keys) {
      requests.push([...keys]);
      return keys.map(key => values.get(key) ?? null);
    },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async list() { return [...values.keys()]; },
  };
  const hintKey = "public-page-snapshot:refs:test";
  const previous = JSON.stringify(["entry:shared", "asset:expired", "entry:shared", "config:private"]);
  const refs = prefetchReferenceCache(cache, hintKey, Promise.resolve(previous));
  assert.deepEqual(await refs.reader.getMany(["asset:new", "entry:shared"]), ["new asset", "current entry"]);
  await cache.put("entry:shared", "updated entry");
  assert.equal(await refs.reader.get("entry:shared"), "updated entry");
  await refs.store();
  assert.deepEqual(requests, [["entry:shared", "asset:expired"], ["asset:new"]]);
  assert.deepEqual(JSON.parse(values.get(hintKey)!), ["asset:new", "entry:shared"]);
});

describe("public reference scan", () => {
  it("reads editor references and a stored survey reference, and leaves json, table, and text alone", () => {
    assert.deepEqual(collectKnownFieldRefs({ reference: "module.article", id: "m" }, "json", embeds, matches), []);
    assert.deepEqual(collectKnownFieldRefs([[{ reference: "link", id: "l" }]], "table", embeds, matches), []);
    assert.deepEqual(collectKnownFieldRefs({ reference: "link", id: "l" }, "text", embeds, matches), []);
    assert.deepEqual(collectKnownFieldRefs({ reference: "survey", id: "f" }, "survey", embeds, matches), [
      { reference: "survey", id: "f" },
    ]);
    assert.deepEqual(
      collectKnownFieldRefs({
        image: { reference: "asset.image", id: "img", target: "_self" },
        note: { content: "asset.image hidden", references: [{ key: "a", reference: "module.article", id: "from-editor" }] },
        form: { reference: "survey", id: "f", nested: { reference: "link", id: "inside-form" } },
      }, "object", embeds, matches),
      [
        { reference: "asset.image", id: "img" },
        { reference: "module.article", id: "from-editor" },
        { reference: "survey", id: "f" },
      ],
    );
    assert.deepEqual(collectTypedValueRefs({
      content: "reference menu id stays in the string",
      references: [
        { key: "a", type: "link", value: { reference: "asset.link", id: "lnk", target: "_blank" } },
        { key: "b", reference: "asset.video", id: "vid" },
      ],
    }, "html", embeds, matches), [
      { reference: "asset.link", id: "lnk" },
      { reference: "asset.video", id: "vid" },
    ]);
    assert.deepEqual(collectKnownFieldRefs({
      re: "banners",
      custom: [{ reference: "asset.image", id: "unused" }],
      image: { reference: "asset.image", id: "kept" },
    }, "object", embeds, matches), [
      { reference: "asset.image", id: "kept" },
    ]);
    assert.deepEqual(collectKnownFieldRefs({
      re: "custom",
      custom: [{ reference: "asset.image", id: "used" }],
    }, "object", embeds, matches), [
      { reference: "asset.image", id: "used" },
    ]);
    assert.deepEqual(collectKnownFieldRefs({ reference: "asset.link", id: "lnk", target: "_self" }, "link", embeds, matches), [
      { reference: "asset.link", id: "lnk" },
    ]);
    assert.deepEqual(collectKnownFieldRefs({
      children: [{ link: { reference: "module.article", id: "child" } }],
    }, "tree", embeds, matches), [
      { reference: "module.article", id: "child" },
    ]);
  });
});

describe("public reference walker", () => {
  it("checks individual generations when reusing a small asset bundle", async () => {
    const ids = Array.from({ length: 10 }, (_, index) => `image-${index}`);
    const updatedId = ids[0]!;
    let updated = false;
    const queries: { sql: string; params: unknown[] }[] = [];
    const database = fakeDatabase(queries, sql => sql.includes("cms_asset_resource_extensions") ? ids.map(id => ({
      id, resource_id: `https://cdn.example/${updated && id === updatedId ? "replacement" : id}.png`,
      provider_key: "remote-url", source_status: "active", status: "active", asset_type: "image", content_type: "image/png",
    })) : []);
    const stored = memoryCache();
    const batches: string[][] = [];
    const cache: Cache = { ...stored, getManyBatchSize: 20, async getMany(keys) {
      batches.push([...keys]);
      return stored.getMany!(keys);
    } };
    const resolve = () => resolvePublicRefs({
      database, cache, host: { siteId: "site", defaultLocale: "en", supportedLocales: ["en"] }, locale: "en",
      catalog: appCms.types, assetBundleGeneration: "unchanged-site-generation",
      initial: ids.map(id => ({ reference: "asset.image", id })),
    });
    const urls = async () => (await resolve()).refs.asset?.image?.map(image => (image as { url: string }).url);
    const original = ids.map(id => `https://cdn.example/${id}.png`);

    assert.deepEqual(await urls(), original);
    assert.deepEqual(await urls(), original);
    assert.equal(queries.length, 1);
    assert.equal(batches.length, 2);
    assert.match(batches[1]![0]!, /^asset-bundle:v2:/);
    assert.deepEqual(batches[1]!.slice(1), ids.map(assetPublicationGenerationKey));

    updated = true;
    await stored.put(assetPublicationGenerationKey(updatedId), "asset-updated");
    const replacement = ["https://cdn.example/replacement.png", ...original.slice(1)];
    assert.deepEqual(await urls(), replacement);
    assert.deepEqual(await urls(), replacement);
    assert.equal(queries.length, 2);
  });

  it("reads asset cache entries concurrently with a bounded batch", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    let running = 0, maximum = 0;
    const cache: Cache = {
      async get() { running += 1; maximum = Math.max(maximum, running); await new Promise<void>((resolve) => setImmediate(resolve)); running -= 1; return null; },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async put() {}, async delete() {}, async list() { return []; },
    };
    await resolvePublicRefs({ database: fakeDatabase(queries, () => []), cache,
      host: { siteId: "site-1", defaultLocale: "en", supportedLocales: ["en"] }, locale: "en", catalog: appCms.types,
      initial: Array.from({ length: 45 }, (_, index) => ({ reference: "asset.image", id: `image-${index}` })) });
    assert.equal(maximum, 20);
    assert.equal(queries.filter((query) => query.sql.includes("cms_asset_resource_extensions")).length, 1);
  });

  it("joins shared storage files in the asset lookup and exposes URLs and sizes only on the public asset mount", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const ids = ["shared", "shared", "private", "other", "deleted"];
    const database = fakeDatabase(queries, sql => {
      if (!sql.includes("cms_asset_resource_extensions")) return [];
      return ids.map((resource_id, index) => ({
        id: String(index), resource_id, provider_key: "storage", source_status: "active", status: "active", asset_type: "image",
        ...(resource_id === "deleted" ? {} : {
          delivery_id: resource_id, delivery_mount_key: resource_id === "other" ? "other" : "asset",
          delivery_visibility: resource_id === "private" ? "private" : "public", delivery_storage_key: "local",
          delivery_logical_path: "/files/" + resource_id, delivery_path: "/files/" + resource_id, delivery_size: 10,
        }),
      }));
    });
    const result = await resolvePublicRefs({ database, host: { siteId: "site", defaultLocale: "en", supportedLocales: ["en"] },
      locale: "en", catalog: appCms.types, initial: ids.map((_, index) => ({ reference: "asset.image", id: String(index) })) });
    assert.equal(queries.length, 1);
    assert.match(queries[0]!.sql, /left join "storage_entries"/i);
    assert.deepEqual(queries[0]?.params, ["active", "storage", "0", "1", "2", "3", "4"]);
    const images = result.refs.asset?.image as { title: string; byteSize?: number; storage?: true; url: string }[];
    assert.deepEqual(images.map(image => image.byteSize), [10, 10, undefined, undefined, undefined]);
    assert.deepEqual(images.map(image => image.storage), [true, true, undefined, undefined, undefined]);
    assert.ok(images[0]?.url);
    assert.equal(images[0]?.url, images[1]?.url);
    assert.deepEqual(images.slice(2).map(image => image.url), ["", "", ""]);
  });

  it("publishes versioned asset cache entries in one batch across reference rounds", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const database = fakeDatabase(queries, sql => sql.includes("cms_asset_resource_extensions")
      ? (queries.at(-1)?.params ?? []).slice(2).map(id => ({
        id, resource_id: `https://cdn.example/${id}`, provider_key: "remote-url", source_status: "active", status: "active", asset_type: "image",
      })) : []);
    const stored = memoryCache();
    const writes: string[][] = [];
    const cache = {
      ...stored,
      async putMany(entries: readonly (readonly [string, string])[]) {
        writes.push(entries.map(([key]) => key));
        for (const [key, value] of entries) await stored.put(key, value);
      },
    };
    const reference = {
      ...appCms.types.resolvers[0]!,
      matches: (name: string) => name === "chain",
      place() {},
      async resolve() {
        return [{ reference: "chain", id: "root", record: {}, translations: [], refs: [
          { reference: "asset.file", id: "first" },
          { reference: "asset.image", id: "second" },
        ] }];
      },
    };
    const result = await resolvePublicRefs({
      database, cache, host: { siteId: "site", defaultLocale: "en", supportedLocales: ["en"] }, locale: "en",
      catalog: { ...appCms.types, matches: name => reference.matches(name) || appCms.types.matches(name), resolvers: [...appCms.types.resolvers, reference] },
      initial: [{ reference: "asset.image", id: "first" }, { reference: "chain", id: "root" }],
    });
    assert.deepEqual(queries.filter(query => query.sql.includes("cms_asset_resource_extensions")).map(query => query.params.slice(2)), [["first"], ["second"]]);
    assert.deepEqual(writes, [["asset:first", "asset:second"]]);
    assert.equal(result.refs.asset?.image?.length, 2);
    assert.equal(result.refs.asset?.file?.length, 1);
  });

  it("loads every asset kind with one SQL, keeps an active asset when its source is off, and does not query a cached inactive row again", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const database = fakeDatabase(queries, () => [{
      id: "img-1",
      alt: null,
      asset_type: "file",
      content_type: "image/png",
      status: "active",
      width: 12,
      height: null,
      resource_id: "https://cdn.example/a.png",
      provider_key: "remote-url",
      source_status: "active",
    }, {
      id: "blank",
      alt: "empty",
      asset_type: "image",
      content_type: "application/pdf",
      status: "active",
      width: null,
      height: null,
      resource_id: "https://cdn.example/blank.pdf",
      provider_key: "remote-url",
      source_status: "inactive",
    }, {
      id: "gone",
      alt: "gone",
      asset_type: "audio",
      content_type: "audio/mpeg",
      status: "inactive",
      width: null,
      height: null,
      resource_id: "https://cdn.example/gone.mp3",
      provider_key: "remote-url",
      source_status: "active",
    }, {
      id: "clip",
      alt: null,
      asset_type: "video",
      content_type: null,
      status: "active",
      width: null,
      height: null,
      resource_id: "z_zkYm1RxBE",
      provider_key: "youtube",
      source_status: "active",
    }]);
    const cache = memoryCache();
    const host = { siteId: "site-1", defaultLocale: "en", supportedLocales: ["en"] };
    const first = await resolvePublicRefs({
      database,
      cache,
      translation: { async getMany() { throw new Error("default locale must not call getMany"); }, async submit() { throw new Error("submit"); }, async readSource() { return undefined; } } as never,
      host,
      locale: "en",
      catalog: appCms.types,
      initial: [
        { reference: "asset.image", id: "img-1" },
        { reference: "asset.file", id: "blank" },
        { reference: "asset.audio", id: "gone" },
        { reference: "asset.video", id: "clip" },
        { reference: "survey", id: "form-1" },
      ],
    });
    const assetSql = queries.filter((query) => query.sql.includes("cms_asset_resource_extensions"));
    assert.equal(assetSql.length, 1);
    assert.deepEqual(assetSql[0]?.params.slice(2).sort(), ["blank", "clip", "gone", "img-1"]);
    assert.equal(first.refs.asset?.audio, undefined);
    assert.equal(first.refs.module, undefined);
    const image = first.refs.asset?.image?.[0] as { id: string; alt: string; width?: number; height?: number; url: string; delivery: { url: string } };
    assert.equal(image.id, "img-1");
    assert.equal(image.alt, "");
    assert.equal(image.width, 12);
    assert.equal(image.height, undefined);
    assert.equal(image.delivery.url, "https://cdn.example/a.png");
    const file = first.refs.asset?.file?.[0] as { id: string; url: string; width?: number };
    assert.equal(file.id, "blank");
    assert.equal(file.url, "");
    assert.equal(file.width, undefined);
    const video = first.refs.asset?.video?.[0] as { id: string; url: string };
    assert.equal(video.id, "clip");
    assert.equal(video.url, "https://www.youtube-nocookie.com/embed/z_zkYm1RxBE");
    assert.equal((video as { poster?: { url: string } }).poster, undefined);
    assert.equal(await cache.get("asset:gone") !== null, true);

    await resolvePublicRefs({
      database,
      cache,
      host,
      locale: "en",
      catalog: appCms.types,
      initial: [{ reference: "asset.audio", id: "gone" }],
    });
    assert.equal(queries.filter((query) => query.sql.includes("cms_asset_resource_extensions")).length, 1);
  });

  it("publishes an active image poster and leaves a non-image poster off the record", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const database = fakeDatabase(queries, () => {
      const params = queries.at(-1)?.params ?? [];
      if (params.includes("cover") || params.includes("notes")) {
        return [
          ...(params.includes("cover") ? [{
            id: "cover", alt: "Cover", title: null, remark: null, asset_type: "image", content_type: "image/jpeg", status: "active",
            width: 80, height: 40, poster_extension_id: null, resource_id: "https://cdn.example/cover.jpg", provider_key: "remote-url", source_status: "active",
          }] : []),
          ...(params.includes("notes") ? [{
            id: "notes", alt: null, title: null, remark: null, asset_type: "file", content_type: "application/pdf", status: "active",
            width: null, height: null, poster_extension_id: null, resource_id: "https://cdn.example/notes.pdf", provider_key: "remote-url", source_status: "active",
          }] : []),
        ];
      }
      return [{
        id: "clip", alt: null, title: "Clip", remark: null, asset_type: "video", content_type: "video/mp4", status: "active",
        width: null, height: null, poster_extension_id: "cover", resource_id: "https://cdn.example/a.mp4", provider_key: "remote-url", source_status: "active",
      }, {
        id: "other", alt: null, title: "Other", remark: null, asset_type: "video", content_type: "video/mp4", status: "active",
        width: null, height: null, poster_extension_id: "notes", resource_id: "https://cdn.example/b.mp4", provider_key: "remote-url", source_status: "active",
      }];
    });
    const result = await resolvePublicRefs({
      database, cache: memoryCache(), host: { siteId: "site-1", defaultLocale: "en", supportedLocales: ["en"] },
      locale: "en", catalog: appCms.types,
      initial: [{ reference: "asset.video", id: "clip" }, { reference: "asset.video", id: "other" }],
    });
    const videos = result.refs.asset?.video as { id: string; poster?: { url: string }; byteSize?: number; storage?: true }[];
    assert.equal(videos.find((item) => item.id === "clip")?.poster?.url, "https://cdn.example/cover.jpg");
    assert.equal(videos.find((item) => item.id === "other")?.poster, undefined);
    assert.equal(videos.find((item) => item.id === "clip")?.byteSize, undefined);
    assert.ok(videos.every((item) => item.storage === undefined));
    assert.equal(queries.filter((query) => query.sql.includes("cms_asset_resource_extensions")).length, 2);
  });

  it("only looks up authored asset copy for a localized page", async () => {
    const assets = [
      { id: "decorative", asset_type: "image", alt: "", title: "Decorative" },
      { id: "captioned", asset_type: "image", alt: "Factory", title: "Factory" },
      { id: "untitled", asset_type: "link", title: null },
      { id: "named", asset_type: "link", title: "Contact" },
    ];
    const keysRead: string[] = [];
    const database = fakeDatabase([], () => assets.map(asset => ({
      ...asset, resource_id: "https://example.com", provider_key: "remote-url", source_status: "active", status: "active",
    })));
    const result = await resolvePublicRefs({
      database, host: { siteId: "site", defaultLocale: "en", supportedLocales: ["en", "ja-jp"] },
      locale: "ja-jp", catalog: appCms.types,
      initial: assets.map(asset => ({ reference: `asset.${asset.asset_type}`, id: asset.id })),
      translation: {
        async getManyWithSource(keys: readonly string[]) {
          keysRead.push(...keys);
          return keys.map(() => ({ source: { version: 1 }, record: { sourceVersion: 1, value: { alt: "\u5de5\u5834", title: " " } } }));
        },
      } as never,
    });
    assert.deepEqual(keysRead.sort(), ["cms.link.named", "cms.storage.captioned"]);
    assert.equal((result.refs.asset?.image?.[1] as { alt: string }).alt, "\u5de5\u5834");
    assert.equal((result.refs.asset?.link?.[1] as { title: string }).title, "Contact");
  });

  for (const variant of ["current", "stale", "missing"] as const) {
    it(`resolves entity fields and ${variant} page translations by source version`, async (t) => {
      const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
      t.after(() => database.close());
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
      const module = await createCmsModuleService(database).create(site.id, { key: "foo.bar", type: "page", name: "Foo", routePrefix: "" });
      await installEntityFixture(database, module.id, { key: module.key, entryProperties: [
        { key: "caption", type: "text", locale: true }, { key: "cover", type: "image" }, { key: "payload", type: "json" },
      ] });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/hello", templateKey: "page" } });
      const source = { link: { reference: "asset.link", id: "source" } };
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify(source), entry.page!.id).run();
      await database.prepare('update "cms_entry_foo.bar" set field_caption=?,field_cover=?,field_payload=? where id=?')
        .bind("Caption", "image", JSON.stringify({ reference: "asset.image", id: "ignored" }), entry.id).run();
      const requested = new Set<string>();
      const cache = memoryCache();
      const read = cache.get.bind(cache);
      cache.get = async key => { requested.add(key); return read(key); };
      const pageKey = `cms.module.${site.id}.${module.id}.page.${entry.id}`;
      const keysRead: string[] = [];
      const resolved = await resolvePublicRefs({ database, cache, catalog: appCms.types,
        host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en", "zh"] }, locale: "zh",
        initial: [{ reference: "module.foo.bar", id: entry.id }],
        translation: { async getManyWithSource(keys: readonly string[]) {
          keysRead.push(...keys);
          return keys.map(key => variant === "missing" ? undefined : {
            source: { version: 2, source: key === pageKey ? source : { caption: "Caption" } },
            record: { sourceVersion: variant === "current" ? 2 : 1, value: key === pageKey
              ? { link: { reference: "asset.link", id: "translated" } } : { caption: "\u6807\u9898" } },
          });
        } } as never,
      });
      const projected = resolved.refs.module?.["foo.bar"]?.[0] as { id: string; path: string; fields: Record<string, unknown> };
      assert.equal(projected.id, entry.id);
      assert.equal(projected.path, "/hello");
      assert.equal(projected.fields.caption, variant === "current" ? "\u6807\u9898" : "Caption");
      assert.deepEqual(projected.fields.cover, { reference: "asset.image", id: "image" });
      assert.deepEqual(projected.fields.payload, { reference: "asset.image", id: "ignored" });
      assert.ok(keysRead.includes(pageKey));
      assert.ok(requested.has("asset:image"));
      assert.ok(requested.has("asset:source"));
      assert.equal(requested.has("asset:translated"), variant === "current");
      assert.equal(requested.has("asset:ignored"), false);
      assert.equal(resolved.complete, variant === "current");
    });
  }

  it("queries each side of a reference cycle once", async () => {
    let calls = 0;
    const seen: string[] = [];
    const resolver = {
      name: "module",
      types: ["module"],
      matches: (reference: string) => reference === "module.page",
      parse: () => undefined,
      toRef: () => null,
      valueReference: () => null,
      probes: { hit: ["module.page"], miss: ["asset.image"] },
      place() {},
      async resolve(_ctx: unknown, refs: readonly { id: string; reference: string }[]) {
        calls += 1;
        seen.push(...refs.map((ref) => ref.id));
        return refs.map((ref) => ({
          reference: ref.reference,
          id: ref.id,
          record: { id: ref.id },
          refs: [{ reference: "module.page", id: ref.id === "a" ? "b" : "a" }],
          translations: [] as readonly { key: string; source: null; apply: () => readonly { reference: string; id: string }[] }[],
        }));
      },
    };
    const resolved = await resolvePublicRefs({
      database: fakeDatabase([], () => []),
      host: { siteId: "site-1", defaultLocale: "en", supportedLocales: ["en"] },
      locale: "en",
      catalog: {
        empty: { name: "empty", types: [], embeds: [] },
        resolvers: [resolver],
        types: ["module"],
        embeds: new Set<string>(),
        matches: (reference: string) => reference === "module.page",
      },
      initial: [{ reference: "module.page", id: "a" }, { reference: "module.page", id: "a" }],
    });
    assert.equal(calls, 2);
    assert.deepEqual(seen, ["a", "b"]);
    assert.equal(resolved.complete, true);
  });

  it("applies every translation task that shares a key and fetches that key once", async () => {
    const fetches: string[][] = [];
    const titles = new Map<string, string>();
    const resolver = {
      name: "asset",
      types: ["image"],
      matches: (reference: string) => reference === "asset.image" || reference === "asset.file",
      parse: () => undefined,
      toRef: () => null,
      valueReference: () => null,
      probes: { hit: ["asset.image"], miss: ["module.page"] },
      place() {},
      async resolve(_ctx: unknown, refs: readonly { id: string; reference: string }[]) {
        return refs.map((ref) => {
          const record = { id: ref.id, title: "Source" };
          return {
            reference: ref.reference,
            id: ref.id,
            record,
            refs: [] as { reference: string; id: string }[],
            translations: [{
              key: `cms.storage.${ref.id}`,
              source: { alt: "Source" },
              apply(translated: { alt?: string } | undefined) {
                if (translated?.alt) {
                  record.title = translated.alt;
                  titles.set(ref.reference, record.title);
                }
                return [];
              },
            }],
          };
        });
      },
    };
    await resolvePublicRefs({
      database: fakeDatabase([], () => []),
      host: { siteId: "site-1", defaultLocale: "en", supportedLocales: ["en", "zh"] },
      locale: "zh",
      catalog: {
        empty: { name: "empty", types: [], embeds: [] },
        resolvers: [resolver],
        types: ["image"],
        embeds: new Set<string>(),
        matches: (reference: string) => reference === "asset.image" || reference === "asset.file",
      },
      initial: [{ reference: "asset.image", id: "same" }, { reference: "asset.file", id: "same" }],
      translation: { async getManyWithSource(keys: readonly string[]) {
        fetches.push([...keys]);
        return keys.map(() => ({ source: { version: 1, source: { alt: "Source" } }, record: { sourceVersion: 1, value: { alt: "\u8bd1\u6587" } } }));
      } } as never,
    });
    assert.deepEqual(fetches, [["cms.storage.same"]]);
    assert.equal(titles.get("asset.image"), "\u8bd1\u6587");
    assert.equal(titles.get("asset.file"), "\u8bd1\u6587");
  });

  it("collects a referenced entry from its saved page locale instead of the source page", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => database.close());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "foo.bar", type: "page", name: "Foo", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: module.key });
    const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/hello", templateKey: "page" } });
    assert.ok(entry.page);
    await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ link: { reference: "asset.link", id: "source" } }), entry.page.id).run();
    await database.prepare("insert into cms_page_locales (page_id, locale, content_json, revision) values (?, ?, ?, 1)").bind(entry.page.id, "zh", JSON.stringify({ link: { reference: "asset.link", id: "slotted" } })).run();
    const requested = new Set<string>();
    const cache = memoryCache();
    const read = cache.get.bind(cache);
    cache.get = async (key) => { requested.add(key); return read(key); };
    const keysRead: string[] = [];
    await resolvePublicRefs({
      database,
      cache,
      catalog: appCms.types,
      host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en", "zh"] },
      locale: "zh",
      initial: [{ reference: "module.foo.bar", id: entry.id }],
      translation: { async getManyWithSource(keys: readonly string[]) {
        keysRead.push(...keys);
        return keys.map(() => undefined);
      } } as never,
    });
    assert.equal(requested.has("asset:slotted"), true);
    assert.equal(requested.has("asset:source"), false);
    assert.equal(keysRead.some((key) => key.includes(".page.")), false);
  });

  it("reuses a large public entry bundle only within the same published generation", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => database.close());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key });
    const entries = createCmsEntryService(database);
    const refs = [];
    for (let i = 0; i < 20; i++) refs.push({ reference: "module.article", id: (await entries.create(module.id, {})).id });
    const observed = { ...database, batchConcurrentReads() { return this; } };
    const cache = memoryCache();
    const reads: string[] = [];
    const get = cache.get.bind(cache);
    cache.get = async key => { reads.push(key); return get(key); };
    const resolve = (entryGeneration: string) => resolvePublicRefs({
      database: observed, cache, catalog: appCms.types, locale: "en", followEntryPages: false, entryGeneration,
      host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] },
      initial: refs,
    });
    const cold = await resolve("initial");
    assert.equal(cold.refs.module?.article?.length, 20);
    const bundle = reads.find(key => key.startsWith("entry-reference-bundle:"))!;
    assert.ok(await get(bundle));
    reads.length = 0;
    const hit = await resolve("initial");
    assert.deepEqual(hit.refs, cold.refs);
    assert.deepEqual(reads.filter(key => key.startsWith("entry")), [bundle]);

    await database.prepare("update cms_entry_article set status='inactive' where id=?").bind(refs[0]!.id).run();
    const changed = await resolve("updated");
    assert.equal(changed.refs.module?.article?.length, 19);
    await cache.put(bundle, JSON.stringify(Array.from({ length: 20 }, () => ({ id: refs[0]!.id }))));
    assert.equal((await resolve("initial")).refs.module?.article?.length, 19);
  });

  it("checks cold entry refills together and discards superseded records across entity tables", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => database.close());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(database);
    const entries = createCmsEntryService(database);
    const refs = [];
    for (const key of ["product", "article", "category"]) {
      const module = await modules.create(site.id, { key, name: key, type: "model" });
      await installEntityFixture(database, module.id, { key });
      refs.push({ reference: `module.${key}`, id: (await entries.create(module.id, {})).id });
    }
    const sql: string[] = [];
    const readBatches: number[] = [];
    const observed = {
      ...database,
      prepare(statement: string) { sql.push(statement); return database.prepare(statement); },
      batch(statements: Parameters<typeof database.batch>[0]) {
        readBatches.push(statements.length);
        return database.batch(statements);
      },
    };
    let writes = 0;
    const storage = memoryCache();
    const cache: Cache = {
      ...storage,
      async putMany(records) {
        for (const [key, value] of records) await storage.put(key, value);
        if (++writes !== 1) return;
        await database.prepare("update cms_entry_product set revision=revision+1 where id=?").bind(refs[0]!.id).run();
        await database.prepare("update cms_entry_article set translation_generation=translation_generation+1 where id=?").bind(refs[1]!.id).run();
      },
    };
    const resolve = () => resolvePublicRefs({
      database: observed, cache, catalog: appCms.types, locale: "en",
      host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] },
      initial: refs,
    });
    const cold = await resolve();
    assert.equal(Object.keys(cold.refs.module ?? {}).length, 3);
    assert.deepEqual(readBatches, [3]);
    assert.equal(writes, 1);
    const guard = sql.filter(statement => / as ready/i.test(statement));
    assert.equal(guard.length, 1);
    assert.match(guard[0]!, /union all/i);
    for (const ref of refs.slice(0, 2)) assert.equal(await storage.get(`entry:${ref.id}`), null);
    assert.ok(await storage.get(`entry:${refs[2]!.id}`));
    await resolve();
    assert.equal(JSON.parse((await storage.get(`entry:${refs[0]!.id}`))!).revision, 2);
    assert.equal(JSON.parse((await storage.get(`entry:${refs[1]!.id}`))!).sourceReady, false);

    const fresh = memoryCache();
    const productKey = `entry:${refs[0]!.id}`;
    const articleKey = `entry:${refs[1]!.id}`;
    const categoryKey = `entry:${refs[2]!.id}`;
    const product = JSON.parse((await storage.get(productKey))!);
    const article = JSON.parse((await storage.get(articleKey))!);
    const calls: string[][] = [];
    const protectedCache: Cache = {
      ...fresh,
      async compareAndSwap(changes) {
        calls.push(changes.map(([key]) => key));
        if (calls.length === 1) {
          await database.prepare("update cms_entry_product set revision=revision+1 where id=?").bind(refs[0]!.id).run();
          await fresh.put(productKey, JSON.stringify({ ...product, revision: 3 }));
        }
        const applied = [];
        for (const [key, expected, value] of changes) {
          const matched = await fresh.get(key) === expected;
          if (matched && value === null) await fresh.delete(key);
          else if (matched && value !== null) await fresh.put(key, value);
          applied.push(matched);
        }
        if (calls.length === 1) {
          await database.prepare("update cms_entry_article set revision=revision+1 where id=?").bind(refs[1]!.id).run();
          await fresh.put(articleKey, JSON.stringify({ ...article, revision: 2 }));
          await database.prepare("update cms_entry_category set revision=revision+1 where id=?").bind(refs[2]!.id).run();
        }
        return applied;
      },
    };
    sql.length = 0;
    const protectedRead = await resolvePublicRefs({
      database: observed, cache: protectedCache, catalog: appCms.types, locale: "en",
      host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] }, initial: refs,
    });
    assert.deepEqual(protectedRead.refs, cold.refs);
    assert.deepEqual(calls, [[productKey, articleKey, categoryKey], [articleKey, categoryKey]]);
    assert.equal(sql.filter(statement => / as ready/i.test(statement)).length, 1);
    assert.equal(JSON.parse((await fresh.get(productKey))!).revision, 3);
    assert.equal(JSON.parse((await fresh.get(articleKey))!).revision, 2);
    assert.equal(await fresh.get(categoryKey), null);
  });

  it("groups an entire reference round before batching database reads", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => database.close());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: module.key });
    const entries = createCmsEntryService(database);
    const initial = [];
    const paths = [];
    for (let index = 0; index < 105; index++) {
      const path = `/article-${index}`;
      const entry = await entries.create(module.id, { page: { routeKey: path, templateKey: "page" } });
      assert.ok(entry.page);
      paths.push(path);
      initial.push({ reference: "module.article", id: entry.id });
    }
    const statementSizes = { entries: [] as number[], projections: [] as number[], paths: [] as number[] };
    const observed = {
      ...database,
      prepare(statement: string) {
        const sizes = statement.includes('from "cms_entry_article" where module_id=? and id in') ? statementSizes.entries
          : /select id,route_path from [" ]*cms_pages\b/i.test(statement) ? statementSizes.paths : undefined;
        sizes?.push(statement.match(/\?/g)?.length ?? 0);
        if (/as ref_route_path\b/.test(statement)) statementSizes.projections.push(statement.match(/\?/g)?.length ?? 0);
        return database.prepare(statement);
      },
    };
    const cache = memoryCache();
    const noEntryKeys = {
      ...cache,
      async get(key: string) {
        assert.ok(!key.startsWith("entry:"));
        return cache.get(key);
      },
      async getMany(keys: readonly string[]) {
        assert.ok(keys.every(key => !key.startsWith("entry:")));
        return cache.getMany(keys);
      },
      async put(key: string, value: string) {
        assert.ok(!key.startsWith("entry:"));
        return cache.put(key, value);
      },
    };
    const resolve = (referenceEntryReads: ReferenceEntryReads) => resolvePublicRefs({
      database: observed, cache: noEntryKeys, catalog: appCms.types, locale: "en", followEntryPages: false, referenceEntryReads,
      host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] }, initial,
    });
    const referenceEntryReads: ReferenceEntryReads = { entries: new Map(), routePaths: new Map() };
    const resolved = await resolve(referenceEntryReads);
    assert.deepEqual(resolved.refs.module?.article?.map(record => record && typeof record === "object" && "path" in record ? record.path : undefined), paths);
    assert.deepEqual(statementSizes, { entries: [100, 7], projections: [100, 7], paths: [] });
    assert.deepEqual((await resolve(referenceEntryReads)).refs, resolved.refs);
    assert.deepEqual(statementSizes, { entries: [100, 7], projections: [100, 7], paths: [] });
    assert.deepEqual((await resolve({ entries: new Map(), routePaths: new Map() })).refs, resolved.refs);
    assert.deepEqual(statementSizes, { entries: [100, 7, 100, 7], projections: [100, 7, 100, 7], paths: [] });
  });

  it("batch-loads distinct cold parents only from the declared module", async (t) => {
    const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => db.close());
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const host = await createCmsSiteService(db).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(db);
    const category = await modules.create(host.id, { key: "category", name: "Category", type: "model", parentKey: "category" });
    const product = await modules.create(host.id, { key: "product", name: "Product", type: "model", parentKey: "category" });
    const unrelated = await modules.create(host.id, { key: "unrelated", name: "Unrelated", type: "model" });
    const article = await modules.create(host.id, { key: "article", name: "Article", type: "model", parentKey: "unrelated" });
    for (const module of [category, product, unrelated, article]) await installEntityFixture(db, module.id, { key: module.key });
    const entries = createCmsEntryService(db);
    const first = await entries.create(category.id, {});
    const second = await entries.create(category.id, { parentEntryId: first.id });
    const childIds: string[] = [];
    for (const parent of [first, second, first]) {
      const child = await entries.create(product.id, { parentEntryId: parent.id });
      childIds.push(child.id);
    }

    const cache = memoryCache();
    const sql: string[] = [];
    const observed = { ...db, prepare(statement: string) { sql.push(statement); return db.prepare(statement); } };
    const resolve = () => resolvePublicRefs({
      database: observed, cache, catalog: appCms.types, locale: "en",
      host: { siteId: host.id, defaultLocale: "en", supportedLocales: ["en"] },
      initial: childIds.map(id => ({ reference: "module.product", id })),
    });
    const cold = await resolve();
    assert.equal(cold.refs.module?.product?.length, 3);
    const parentReads = () => sql.filter(q => q.includes('from "cms_entry_category" where module_id=? and id in'));
    assert.equal(parentReads().length, 1);
    assert.match(parentReads()[0]!, /id in \(\?,\?\)/);
    assert.equal(sql.some(q => q.includes('from "cms_entry_unrelated"')), false);
    const parentKey = "entry:" + first.id;
    const stored = JSON.parse((await cache.get(parentKey))!);
    assert.equal(stored.moduleId, category.id);
    sql.length = 0;
    assert.deepEqual((await resolve()).refs, cold.refs);
    assert.equal(parentReads().length, 0);
    await cache.put(parentKey, JSON.stringify({ ...stored, moduleId: unrelated.id }));
    await resolve();
    assert.equal(JSON.parse((await cache.get(parentKey))!).moduleId, category.id);

    const otherParent = await entries.create(unrelated.id, {});
    const otherChild = await entries.create(article.id, { parentEntryId: otherParent.id });
    const keysRead: string[] = [];
    const fresh = memoryCache();
    sql.length = 0;
    const mixed = await resolvePublicRefs({
      database: observed, catalog: appCms.types, locale: "en",
      cache: {
        ...fresh,
        async getMany(keys) {
          keysRead.push(...keys);
          return fresh.getMany(keys);
        },
      },
      host: { siteId: host.id, defaultLocale: "en", supportedLocales: ["en"] },
      initial: [
        ...childIds.map(id => ({ reference: "module.product", id })),
        { reference: "module.category", id: first.id },
        { reference: "module.article", id: otherChild.id },
      ],
    });
    assert.deepEqual(mixed.refs.module?.product, cold.refs.module?.product);
    assert.equal(mixed.refs.module?.category?.length, 1);
    assert.equal(mixed.refs.module?.article?.length, 1);
    assert.equal(keysRead.filter(key => key === parentKey).length, 1);
    const guards = sql.filter(statement => / as ready/i.test(statement));
    assert.equal(guards.length, 2);
    assert.match(guards[1]!, /cms_entry_category.*union all.*cms_entry_unrelated/i);
  });

  it("keeps the owning module when another module names the same entry id", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    t.after(() => database.close());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(database);
    const owner = await modules.create(site.id, { key: "foo.bar", type: "page", name: "Foo", routePrefix: "" });
    const other = await modules.create(site.id, { key: "other", type: "model", name: "Other" });
    await installEntityFixture(database, owner.id, { key: owner.key });
    await installEntityFixture(database, other.id, { key: other.key });
    const entry = await createCmsEntryService(database).create(owner.id, { page: { routeKey: "/hello", templateKey: "page" } });
    const host = { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] };
    const translation = { async getManyWithSource(keys: readonly string[]) { return keys.map(() => undefined); } } as never;
    const resolve = (initial: { reference: string; id: string }[]) => resolvePublicRefs({
      database,
      cache: memoryCache(),
      catalog: appCms.types,
      host,
      locale: "en",
      initial,
      translation,
    });
    const wrongFirst = await resolve([
      { reference: "module.other", id: entry.id },
      { reference: "module.foo.bar", id: entry.id },
    ]);
    const ownerFirst = await resolve([
      { reference: "module.foo.bar", id: entry.id },
      { reference: "module.other", id: entry.id },
    ]);
    assert.equal(wrongFirst.refs.module?.["foo.bar"]?.length, 1);
    assert.equal(wrongFirst.refs.module?.other, undefined);
    assert.equal(ownerFirst.refs.module?.["foo.bar"]?.length, 1);
    assert.equal(ownerFirst.refs.module?.other, undefined);
  });
});

function memoryCache(): Cache {
  const stored = new Map<string, string>();
  return {
    async get(key) { return stored.get(key) ?? null; },
    async put(key, value) { stored.set(key, value); },
    async delete(key) { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() { return [...stored.keys()]; },
  };
}

function fakeDatabase(queries: { sql: string; params: unknown[] }[], rows: (sql: string) => readonly Record<string, unknown>[]): Database {
  return {
    prepare(query: string) {
      let params: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          params = values;
          return statement;
        },
        async first() {
          queries.push({ sql: query, params });
          return null;
        },
        async all<T>() {
          queries.push({ sql: query, params });
          return { results: [...rows(query)] as T[] };
        },
        async run() {
          return { success: true };
        },
      };
      return statement;
    },
    async batch() {
      return [];
    },
  };
}
