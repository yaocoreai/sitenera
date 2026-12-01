import "@service/app/background-modules.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { configTables } from "@service/common/config/index.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { json, type RequestContext } from "@service/common/route/controller.ts";
import { readKeywords, saveKeywords, saveKeywordPlans } from "@service/features/analytics/search-controller.ts";
import { serpTables } from "@service/features/analytics/serp/tables.ts";
import { readSerp, saveSerp } from "@service/features/analytics/serp/config.ts";
import { checkTerm, readSamples, readTrackingSummary } from "@service/features/analytics/serp/controller.ts";
import { dueOn, firstScheduledDay, nextCheck } from "@service/features/analytics/serp/cadence.ts";
import { dispatchSamples } from "@service/features/analytics/serp/work.ts";
import { adapters } from "@service/features/analytics/serp/provider.ts";
import { testDouble } from "./test-double.ts";

test("queued Google and Bing checks match hostnames, persist D1 and R2 evidence, and reuse the day's sample", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    compatibilityDate: "2025-01-01",
    script: "export default {fetch() {return new Response('ok')}}",
    d1Databases: ["DB"],
    r2Buckets: ["STORAGE"],
    kvNamespaces: ["SERVICE_CACHE"],
  }));
  t.after(()=>mf.dispose());
  const binding = await mf.getD1Database("DB");
  for (const statement of renderSqlSchema([...configTables,...queueTables,...scheduleTables,...serpTables]).split(";").filter(s=>s.trim())) {
    await binding.prepare(statement.trim()).run();
  }
  const storage = await mf.getR2Bucket("STORAGE");
  const db = createWorkersD1Database(binding);
  const deliveries: unknown[] = [];
  const app = createServiceAppContext({deployment:"workers",mode:"test",database:db,
    environment:{APP_KEY:crypto.randomUUID(),STORAGE:storage,SERVICE_CACHE:await mf.getKVNamespace("SERVICE_CACHE"),QUEUE:{async send(msg:unknown){ deliveries.push(msg); }}}});
  const runtime = await openBackgroundRuntime(app);
  const request = (body: unknown, query: Record<string,string> = {}) => testDouble<RequestContext>({app,body,query:Object.fromEntries(Object.entries(query).map(([key,value])=>[key,[value]])),json,parse:(schema,value)=>schema.parse(value),
    fail:(_status,code)=>{throw new Error(code);}});
  await saveKeywords(request({keywords:["widget"],revision:0}));
  assert.deepEqual((await readTrackingSummary(request({}))).data.stats, []);
  const defaults = (await readSerp(request({}))).data;
  assert.deepEqual(defaults.channels.map(c => [c.engine, c.provider]), [
    ["google", "direct"], ["bing", "direct"],
  ]);
  const secret="login:private-password";
  const channelId = crypto.randomUUID();
  const extraMarkets = ["GB", "DE", "FR", "JP"];
  const config = await app.config();
  const cryptoService = await app.crypto();
  for (const engine of ["google","bing"] as const) {
    const primary = {channelId, provider:engine==="bing"?"dataforseo":"serpapi",country:"US",language:"en",
      domain:"example.com",enabled:true,credential:secret};
    const channels = [primary];
    if (engine === "google") {
      channels.push(...extraMarkets.map(country => ({ ...primary, channelId: crypto.randomUUID(), country, credential: secret + country })));
      channels.push({ ...primary, channelId: crypto.randomUUID(), enabled: false, credential: "" });
    }
    const key = "analytics.search.serp." + engine;
    const stored = await Promise.all(channels.map(async ({ credential, ...channel }) => ({
      ...channel, revision: 3, encryptedCredential: credential ? await cryptoService.encrypt(credential, key) : "",
    })));
    await config.set(key, { value: { channels: stored }, visibility: "private" });
  }
  const original = (await readSerp(request({}))).data;
  assert.equal(original.channels.length, 7);
  assert.equal(new Set(original.channels.map(c => c.channelId)).size, 7);
  assert.ok(!JSON.stringify(original).includes(secret));
  const all = original.channels.map(({ configured, enabled, ...channel }) => channel).reverse();
  const saved = (await saveSerp(request({revision:original.revision, channels:all}))).data;
  assert.deepEqual(saved.channels.map(c => c.channelId), all.map(c => c.channelId));
  await assert.rejects(() => saveSerp(request({ revision:original.revision, channels:[] })), /search_conflict/);
  let calls=0;
  const upstream = t.mock.method(globalThis,"fetch",async(raw:string|URL,init?:RequestInit)=>{
    calls++;
    const url=new URL(raw);
    if(url.hostname==="serpapi.com"){
      assert.equal(url.searchParams.get("q"),"widget");
      const market = url.searchParams.get("gl")!.toUpperCase();
      assert.equal(url.searchParams.get("api_key"), market === "US" ? secret : secret + market);
      return Response.json({search_metadata:{status:"Success"},organic_results:[
        {position:1,title:"other",link:"https://notexample.com/product"},
        {position:2,title:"other",link:"https://example.com.bad.test/"},
        {position:3,title:"widget",link:"https://shop.example.com/widget"}]});
    }
    assert.equal(url.pathname,"/v3/serp/bing/organic/live/advanced");
    assert.equal(new Headers(init?.headers).get("authorization"),"Basic "+btoa(secret));
    return Response.json({status_code:20000,tasks:[{status_code:20000,result:[{items:[
      {type:"paid",rank_group:1,url:"https://example.com/ad"},
      {type:"organic",rank_group:1,url:"https://other.test/widget",title:"other"}]}]}]});
  });
  const scheduledAt=new Date().toISOString();
  for(const engine of ["google","bing"]) {
    await runtime.schedule.trigger({schedule:"analytics.serp-"+engine,scheduledAt,triggerSource:"cron",traceId:crypto.randomUUID()});
  }
  for(const message of deliveries) assert.deepEqual(await runtime.consume(message,{attempt:1}),{status:"completed"});
  assert.equal(calls,6);
  assert.equal(deliveries.length,9);
  const google = (await readSerp(request({}))).data;
  const remaining = google.channels.filter(c => c.country === "US" && c.enabled).map(({ configured, enabled, ...channel }) => channel);
  await saveSerp(request({revision:google.revision, channels:remaining}));
  await assert.rejects(() => checkTerm(request({engine:"google",keyword:"widget",channelId:google.channels.find(c=>c.country==="GB")!.channelId})), /serp_disabled/);
  for(const { engine, channelId } of remaining) await checkTerm(request({engine,keyword:"widget",channelId}));
  assert.equal(deliveries.length,9);
  const rows=(await db.prepare("select engine,position,url,snapshot_key,result_count from analytics_serp_samples order by engine")
    .all<{engine:string;position:number|null;url:string|null;snapshot_key:string;result_count:number}>()).results;
  assert.equal(rows[0]?.position,null);
  assert.equal(rows[0]?.result_count,1);
  assert.equal(rows[1]?.position,3);
  assert.equal(rows[1]?.url,"https://shop.example.com/widget");
  for(const row of rows){
    const snapshot=await (await storage.get(row.snapshot_key))!.text();
    assert.ok(!snapshot.includes(secret));
    assert.equal(JSON.parse(snapshot).results.length,row.result_count);
  }
  assert.equal((await readSamples(request({}, {engine:"bing",keyword:"idget"}))).data.total,1);
  assert.equal((await readSamples(request({}, {keyword:"%"}))).data.total,0);
  const pageOfRanks = async (page: number, direction: string) => {
    const report = await readSamples(request({}, {page: String(page), pageSize: "1", sortBy: "rank", direction}));
    return report.data.items[0] as {position?: number | null};
  };
  for (const direction of ["asc", "desc"]) {
    assert.equal((await pageOfRanks(1, direction)).position, 3);
    assert.equal((await pageOfRanks(6, direction)).position, null);
  }
  for (const [direction, expected] of [["asc","bing"], ["desc","google"]]) {
    const report = await readSamples(request({}, {pageSize:"1", sortBy:"engine", direction}));
    assert.equal((report.data.items[0] as {engine?:string}).engine, expected);
  }
  const report = (await readSamples(request({}))).data;
  assert.equal(report.trendRange, null);
  assert.ok(report.timings.every(c => c.nextScheduledAt));
  assert.ok(report.timings.find(c => c.channelId === remaining.find(c => c.engine === "bing")!.channelId)?.lastSuccessAt);
  const chart = (await readSamples(request({}, {exactKeyword:"widget",pageSize:"1",page:"2"}))).data;
  const range = chart.trendRange;
  assert.ok(range);
  assert.equal(range.timeZone, "UTC");
  assert.equal(Date.parse(range.to) - Date.parse(range.from), 27 * 86_400_000);
  assert.ok(chart.trend.every(({ day }) => typeof day === "string" && day >= range.from && day <= range.to));
  assert.equal(chart.items.length, 1);
  assert.equal(chart.trend.length, 6);
  assert.equal(chart.trend.find(point => point.engine === "bing")?.position, null);
  const channelChart = (await readSamples(request({}, {exactKeyword:"widget",channelId:remaining.find(c => c.engine === "google")!.channelId}))).data;
  assert.equal(channelChart.trend.length, 1);
  assert.ok(channelChart.trend[0]?.channel_id);
  assert.equal((await readSamples(request({}, {exactKeyword:"ape"}))).data.trend.length, 0);
  const { stats, monitoring } = (await readTrackingSummary(request({}))).data;
  assert.equal(monitoring.length, 1);
  assert.equal(monitoring[0]?.keyword, "widget");
  assert.deepEqual(monitoring[0]?.channels.map(c => [c.engine, c.country, c.position]).sort(), [
    ["bing", "US", null], ["google", "US", 3],
  ]);
  assert.equal(stats.length, 1);
  assert.equal(stats[0]?.checks, 6);
  assert.ok(stats[0]?.lastSuccessAt);
  assert.equal((await readSamples(request({}, {exactKeyword:"ape"}))).data.total,0);
  assert.equal((await readSamples(request({}, {exactKeyword:"widget",channelId:remaining[0]!.channelId}))).data.total,1);
  await db.prepare(`insert into analytics_serp_samples
    (id,day,engine,channel_id,keyword,provider,domain,country,language,revision,status,job_id,position,url,checked_at)
    select 'previous-rank',date(day,'-1 day'),engine,channel_id,keyword,provider,domain,country,language,revision,status,job_id,position,url,
      '2000-01-01T00:00:00.000Z' from analytics_serp_samples where engine='google' and country='US' and provider='serpapi'`).run();
  await db.prepare("update analytics_serp_samples set position=null where engine='google' and country='US' and provider='serpapi'").run();
  const unranked = (await readSamples(request({}, { exactKeyword: "widget" }))).data;
  assert.ok(unranked.trend.some(point => point.engine === "google" && point.country === "US" && point.position == null));
  const latest = (await readTrackingSummary(request({}))).data;
  assert.equal(latest.stats[0]?.checks, 7);

  assert.equal(latest.monitoring[0]?.channels.find(channel => channel.engine === "google")?.position, null);
  await db.prepare("delete from analytics_serp_samples where id='previous-rank'").run();
  await db.prepare("update analytics_serp_samples set position=3 where engine='google' and country='US' and provider='serpapi'").run();
  const current = (await readSerp(request({}))).data;
  const moved = remaining.map(c => ({ ...c, engine: "google" }));
  await saveSerp(request({revision:current.revision, channels:moved}));
  const movedId = remaining.find(c => c.engine === "bing")!.channelId;
  await assert.rejects(() => checkTerm(request({engine:"bing", keyword:"widget", channelId:movedId})), /serp_disabled/);
  const movedSettings = (await config.get("analytics.search.serp.channels"))!.value as { channels: {channelId:string; encryptedCredential:string}[] };
  const ciphertext = movedSettings.channels.find(c=>c.channelId===movedId)!.encryptedCredential;
  assert.equal(await cryptoService.decrypt(ciphertext, "analytics.search.serp.google"), secret);
  const manual = { ...remaining[0]!, engine: "bing", provider: "direct", language: "es-mx", country: "MX" };
  const settings = (await readSerp(request({}))).data;
  await saveSerp(request({revision:settings.revision, channels:[manual]}));
  const tracked = (await readKeywords(request({}))).data;
  await saveKeywordPlans(request({ revision: tracked.revision, keywords: ["widget"], channelIds: [manual.channelId], enabled: true, frequency: "manual" }));
  const before = deliveries.length;
  await dispatchSamples(db, config, await app.queue(), {day:scheduledAt.slice(0,10), engine:"bing", after:""});
  assert.equal(deliveries.length, before);
  assert.equal((await readSamples(request({}))).data.timings[0]?.nextScheduledAt, null);
  await checkTerm(request({engine:"bing",keyword:"widget",channelId:manual.channelId}));
  assert.equal(deliveries.length, before + 1);
  upstream.mock.mockImplementation(async () => new Response('<li class="b_algo"><h2><a href="https://example.com/widget">Widget</a></h2></li>'));
  assert.deepEqual(await runtime.consume(deliveries[before], {attempt:1}), {status:"completed"});
  const directReport = (await readSamples(request({}))).data;
  for (const [field, first, last] of [["country", "DE", "US"], ["language", "en", "es-mx"]] as const) {
    for (const [direction, expected] of [["asc", first], ["desc", last]]) {
      const page = (await readSamples(request({}, {sortBy:field, direction, pageSize:"1"}))).data;
      assert.equal((page.items[0] as Record<string, unknown>)[field], expected);
    }
  }
  assert.ok(directReport.timings[0]?.lastSuccessAt);
  assert.equal(directReport.timings[0]?.nextScheduledAt, null);
  assert.ok(directReport.items.some(item => (item as {provider?:string}).provider === "direct" && item.status === "complete"));
  await db.prepare("update analytics_serp_samples set status='failed', position=null, error=? where provider='direct'")
    .bind("SERP provider HTTP 429").run();
  const afterLimit = (await readSamples(request({}, {exactKeyword:"widget"}))).data;
  assert.equal(afterLimit.total, 7);
  assert.equal(afterLimit.trend.length, 6);
  assert.equal(afterLimit.timings[0]?.lastSuccessAt, null);
  assert.deepEqual((await readTrackingSummary(request({}))).data.stats, stats);

  const expanded = (await saveKeywords(request({ revision: (await readKeywords(request({}))).data.revision, keywords: ["widget", "film", "paper"] }))).data;
  const batch = { revision: expanded.revision, keywords: ["film", "paper"], channelIds: [manual.channelId], frequency: "weekly", enabled: true };
  const updated = (await saveKeywordPlans(request(batch))).data;
  assert.deepEqual(updated.plans.map(p => [p.keyword, p.frequency]), [["widget", "manual"], ["film", "weekly"], ["paper", "weekly"]]);
  await assert.rejects(() => saveKeywordPlans(request(batch)), /search_conflict/);
  await assert.rejects(() => saveKeywordPlans(request({ ...batch, revision: updated.revision, channelIds: ["missing"] })), /invalid_channel/);
  const paused = (await saveKeywordPlans(request({ ...batch, revision: updated.revision, keywords: ["film"], enabled: false }))).data;
  assert.ok(paused.plans.find(p => p.keyword === "paper")?.enabled);
  await assert.rejects(() => checkTerm(request({ engine: "bing", keyword: "film", channelId: manual.channelId })), /channel_not_selected/);
  const anchor = paused.plans.find(p => p.keyword === "paper")!.anchorDay;
  const pending = deliveries.length;
  await dispatchSamples(db, config, await app.queue(), { day: anchor, engine: "bing", after: "" });
  assert.equal(deliveries.length, pending + 1);
  assert.deepEqual(await db.prepare("select keyword from analytics_serp_samples where status='queued'").first(), { keyword: "paper" });
  await saveKeywordPlans(request({ ...batch, revision: paused.revision, keywords: ["paper"], frequency: "manual" }));
  assert.deepEqual(await runtime.consume(deliveries[pending], { attempt: 1 }), { status: "completed" });
  assert.equal((await db.prepare("select status from analytics_serp_samples where keyword='paper'").first<{status:string}>())?.status, "cancelled");
  await checkTerm(request({engine:"bing", keyword:"paper", channelId:manual.channelId}));
  assert.equal(deliveries.length, pending + 2);


});

test("provider errors are separate from a successful query without a match", async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({error:"upstream error containing secret"}));
  const target={engine:"google",keyword:"example",country:"US",language:"en"} as const;
  await assert.rejects(()=>adapters.serpapi(target,"private"),/^Error: SERP provider rejected the query/);
  mock.mock.mockImplementation(async()=>Response.json({status_code:20000,tasks:[{status_code:40501}]}));
  await assert.rejects(()=>adapters.dataforseo({...target,engine:"bing"},"user:pass"),/rejected/);
});

test("channel schedules share UTC slots with the overview across month boundaries", () => {
  for (const [frequency, next] of [["daily","2026-02-01"],["every_3_days","2026-02-03"],["weekly","2026-02-07"]] as const) {
    const plan = { engine:"bing", anchorDay:"2026-01-31", frequency } as const;
    assert.ok(dueOn(plan, plan.anchorDay));
    assert.ok(dueOn(plan, next));
    assert.equal(nextCheck(plan, new Date("2026-01-31T09:25:01Z")), next + "T09:25:00.000Z");
    assert.equal(dueOn(plan, "2026-02-01"), frequency === "daily");
  }
  assert.equal(firstScheduledDay("google",new Date("2026-01-31T09:21Z")),"2026-02-01");
});

test("direct provider reads organic results and treats block pages as failures", async t => {
  const target = {engine:"google",country:"US",language:"en",keyword:"widget"} as const;
  const fetchMock = t.mock.method(globalThis,"fetch", async () => new Response('<div id="search"><div id="tads"><a href="https://ad.test"><h3>Ad</h3></a></div><a href="/url?q=https%3A%2F%2Fexample.com%2Fwidget"><h3>Widget</h3></a></div>'));
  assert.deepEqual((await adapters.direct(target,"")).results,[{rank:1,title:"Widget",url:"https://example.com/widget"}]);
  fetchMock.mock.mockImplementation(async()=> new Response('<li class="b_algo"><h2><a href="/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS8">Widget</a></h2></li>'));
  assert.deepEqual((await adapters.direct({...target,engine:"bing"},"")).results,[{rank:1,title:"Widget",url:"https://example.com/"}]);
  fetchMock.mock.mockImplementation(async()=>new Response("Challenge"));
  await assert.rejects(()=>adapters.direct(target,""), /unavailable/);
  fetchMock.mock.mockImplementation(async()=>new Response("",{status:429}));
  await assert.rejects(()=>adapters.direct(target,""), /429/);
});

test("paid providers use organic position when selecting the first ten results", async t => {
  const target = {engine:"google", country:"US", language:"en", keyword:"example"} as const;
  const rows = Array.from({length:11}, (_, index) => ({
    position:11-index, link:"https://example.com/" + index, title:"Example",
  }));
  const mock = t.mock.method(globalThis,"fetch",async()=>Response.json({search_metadata:{status:"Success"},organic_results:rows}));
  const expected = Array.from({length:10}, (_, i) => i+1);
  assert.deepEqual((await adapters.serpapi(target,"test")).results.map(r => r.rank),expected);
  mock.mock.mockImplementation(async()=>Response.json({status_code:20000,tasks:[{status_code:20000,result:[{items:
    rows.map(r=>({type:"organic",rank_group:r.position,url:r.link,title:r.title}))}]}]}));
  assert.deepEqual((await adapters.dataforseo(target,"test:test")).results.map(r => r.rank),expected);
});

test("an unreadable Bing result cannot promote the following result", async t => {
  t.mock.method(globalThis,"fetch",async()=>new Response(
    '<li class="b_algo"><h2><a href="/ck/a?u=unrecognized">First</a></h2></li>' +
    '<li class="b_algo"><h2><a href="https://example.com">Second</a></h2></li>'));
  await assert.rejects(()=>adapters.direct({engine:"bing",country:"US",language:"en",keyword:"example"},""),/unavailable/);
});
