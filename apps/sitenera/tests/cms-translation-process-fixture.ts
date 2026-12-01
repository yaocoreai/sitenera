import { join } from "node:path";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { readDocumentCache, storeDocumentCache } from "@platform/theme/document-cache.ts";
import { translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { assetCacheKey } from "@service/features/cms/page/ref-type.ts";
import { pageLocaleCacheKey, readPageLocaleRecord, refreshPageLocale } from "@service/features/cms/page/record-cache.ts";
import { reconcileCmsTranslationSources } from "@service/features/cms/translation-sources.ts";
import { createPublicPageService, refreshThemeDocumentCache } from "@service/features/cms/page/service.ts";
import { createCmsThemeService } from "@service/features/cms/theme/service.ts";
import "@service/features/cms/background.ts";

const [root, action, id] = process.argv.slice(2);
const database = createSqliteDatabase(join(root!, "cms.sqlite"), await loadSqliteConstructor());
const cacheDir = join(root!, "cache");
const cache = await openCache({ CACHE_DIR: cacheDir });
const locals = {};
const translation = createTranslationService({ database, cache, queue: { async enqueue() {} } as never });

async function pause() {
  const released = new Promise<void>(resolve => process.once("message", () => resolve()));
  process.send!({ paused: true });
  await released;
}

async function run() {
  const host = "local.example";
  switch (action) {
    case "seed-render":
      await storeDocumentCache(locals, host, "/de", new Response("German"), "", "", { locale: "de", generation: null });
      return null;
    case "old-render": {
      const generation = await cache.get(translationLocaleGenerationKey("fr"));
      await pause();
      await storeDocumentCache(locals, host, "/fr", new Response("Old markup"), "", "", { locale: "fr", generation });
      return null;
    }
    case "publish": {
      await translation.put({ key: "cms.layout.site.concurrent", locale: "fr", value: { caption: "Nouveau" }, origin: "translated" });
      const generation = await cache.get(translationLocaleGenerationKey("fr"));
      await storeDocumentCache(locals, host, "/fr", new Response("New markup"), "", "", { locale: "fr", generation });
      return generation;
    }
    case "slow-refill":
    case "slow-publish": {
      let held = false;
      const slow = createTranslationService({
        database, queue: { async enqueue() {} } as never,
        cache: { ...cache, async put(key, value, options) {
          if (!held && key === "translation:record:fr:cms.layout.site.concurrent") {
            held = true;
            await pause();
          }
          await cache.put(key, value, options);
        } },
      });
      if (action === "slow-refill") {
        await slow.getManyWithSource(["cms.layout.site.concurrent"], "fr", { requireRecord: true });
      } else {
        await slow.put({ key: "cms.layout.site.concurrent", locale: "fr", value: { caption: "Ancien" }, origin: "translated" });
      }
      return null;
    }
    case "read-translation": {
      const [record] = await translation.readCachedCurrent(["cms.layout.site.concurrent"], "fr");
      return record?.value ?? null;
    }
    case "read-render":
      return {
        french: await (await readDocumentCache(locals, host, "/fr"))?.text(),
        german: await (await readDocumentCache(locals, host, "/de"))?.text(),
      };
    case "slow-asset-refill": {
      const pages = createPublicPageService(database, {
        ...cache,
        async put(key, value, options) {
          if (key === assetCacheKey(id!)) await pause();
          return cache.put(key, value, options);
        },
      }, translation);
      const page = await pages.get({ host, path: "/fr/asset-ref" });
      return page.kind === "page" ? page.refs.asset?.image : page.kind;
    }
    case "old-layout-read": {
      const pages = createPublicPageService(database, {
        ...cache,
        async put(key, value, options) {
          if (key.startsWith("layout:" + id)) await pause();
          return cache.put(key, value, options);
        },
      }, translation);
      const page = await pages.get({ host, path: "/fr/example" });
      return page.kind === "page" ? page.layout : page.kind;
    }
    case "save-layout":
      await createCmsThemeService(database).update(id!, {
        expectedRevision: 1, contentJson: '{"settings":{"title":"Current layout"}}',
        translationJson: '{"settings":{"title":"Current layout"}}',
      });
      await refreshThemeDocumentCache(database, cache, "site", id!);
      return null;
    case "read-layout": {
      const page = await createPublicPageService(database, cache, translation).get({ host, path: "/fr/example" });
      return page.kind === "page" ? page.layout : page.kind;
    }
    case "old-locale-read": {
      const key = pageLocaleCacheKey(id!, "fr");
      return readPageLocaleRecord(database, {
        ...cache,
        async put(name, value, options) {
          if (name.startsWith(key) && value === "null") await pause();
          return cache.put(name, value, options);
        },
      }, id!, "fr");
    }
    case "create-draft-before-commit": {
      const themes = createCmsThemeService({
        ...database,
        async batch(statements) {
          await pause();
          return database.batch(statements);
        },
      }, { translation });
      return themes.createPageLocale(id!, "fr");
    }
    case "publish-locale":
      await createCmsThemeService(database).savePageLocale({
        pageId: id!, locale: "fr", expectedRevision: 1, contentJson: '{"messages":{"title":"Published"}}',
      });
      await refreshPageLocale(database, cache, id!, "fr");
      return null;
    case "read-locale":
      return readPageLocaleRecord(database, cache, id!, "fr");
    case "project-layout-first":
    case "project-layout-second":
      return reconcileCmsTranslationSources(database, {
        ...translation,
        async submitGuarded(...args) {
          const submitted = await translation.submitGuarded(...args);
          if (args[1] === "cms.layout.site." + id) await pause();
          return submitted;
        },
      }, async () => ({
        layout: {
          settings: [{ id: action === "project-layout-first" ? "title" : "subtitle", type: "text", locale: true }],
          messages: {},
        },
        templates: [],
        sections: [],
      }));
    case "old-source-worker":
      return reconcileCmsTranslationSources(database, {
        ...translation,
        async submitGuarded(...args) {
          if (args[1] === "cms.storage." + id) await pause();
          return translation.submitGuarded(...args);
        },
      }, async () => { throw new Error("Unexpected theme catalog read"); });
    case "remove-asset": {
      const assets = createCmsAssetService(database, {} as Storage, cache);
      await assets.deleteExtension(id!, 1);
      await reconcileCmsTranslationSources(database, translation, async () => { throw new Error("Unexpected theme catalog read"); });
      return null;
    }
    case "retire-asset-with-paused-clear": {
      const assets = createCmsAssetService(database, {} as Storage, cache);
      await assets.deleteExtension(id!, 1);
      let held = false;
      const slow = createTranslationService({
        database: { ...database, async batch(statements) {
          if (!held) {
            held = true;
            await pause();
          }
          return database.batch(statements);
        } },
        cache,
      });
      return reconcileCmsTranslationSources(database, {
        ...translation,
        clear(input, options) {
          return ("key" in input && input.key === "cms.storage." + id ? slow : translation).clear(input, options);
        },
      }, async () => {
        throw new Error("Unexpected theme catalog read");
      });
    }
    case "publish-asset-translation":
      await translation.put({
        key: "cms.storage." + id, locale: "fr", value: { alt: "Légende" }, origin: "translated",
      });
      await translation.put({
        key: "cms.storage." + id, locale: "de", value: { alt: "Bildunterschrift" }, origin: "translated",
      });
      return null;
    case "read-source":
      return await translation.readSource("cms.storage." + id) ?? null;
    default:
      throw new Error("Unexpected action: " + action);
  }
}

try {
  process.send!({ value: await run() });
} catch (error) {
  process.send!({ error: error instanceof Error ? error.stack : String(error) });
} finally {
  database.close();
  process.disconnect();
}
