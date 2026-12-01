import assert from "node:assert/strict";
import test from "node:test";
import "@service/app/cms.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { findKeywordPages } from "@service/features/cms/seo/keyword-pages.ts";

test("matches public searchable text and localized SEO once per published page and language", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(`
    create table cms_modules(id text, key text, name text, fixed_schema_json text, status text, visibility text, type text);
    create table cms_entry_posts(id text, page_id text, module_id text, status text, translation_generation int, translation_applied int);
    create table cms_pages(id text, module_id text, route_path text, status text);
    create table cms_index_search(owner_id text,locale text,field_key text,search_text text);
    create table cms_seo_locales(page_id text,locale text,title text,description text,keywords text);
    insert into cms_pages values('page1','mod','/widget','active'),('page2','mod','/archived','inactive');
    insert into cms_entry_posts values('post','page1','mod','active',1,1),('old','page2','mod','active',0,0);
    insert into cms_index_search values('post','en','title','100% widget'),('post','en','internal','privateonly'),('old','en','title','widget');
    insert into cms_seo_locales values('page1','en','100% Widget',null,null),('page1','ja',null,'WIDGET',null);
  `);
  const fields = {key:"posts", moduleProperties:[], entryProperties:[
    {key:"title",type:"text",searchable:true}, {key:"internal",type:"text",searchable:true,visibility:"private"},
  ]};
  await db.prepare("insert into cms_modules values('mod','posts','Posts',?,'active','public','page')").bind(JSON.stringify(fields)).run();
  const match = (word: string, page = 1) => findKeywordPages(db, word, page, ["en","ja"], "en");
  assert.deepEqual((await match("Widget")).items.map(r=>[r.path,r.locale]), [["/widget","en"],["/widget","ja"]]);
  assert.equal((await match("%")).total,1);
  assert.equal((await match("privateonly")).total,0);
  assert.deepEqual((await match("widget",2)).items,[]);
  await db.prepare("delete from cms_seo_locales").run();
  assert.equal((await match("widget")).total,1);
});
