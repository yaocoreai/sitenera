import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { Expression, type ExpressionContext } from "@platform/database/expression.ts";
import { jsonTextArray } from "@platform/database/json-table.ts";

type Snapshot = { id: string; signature: string; urls: string };
const snapshots = new WeakMap<Database, Snapshot>();

function uniqueSources(context: ExpressionContext, id: string, asJson = false) {
  const links = jsonTextArray(context, "src.signals", "followLinks");
  const url = asJson ? "min(link.value)" : links.value;
  return `select ${url} as url,1 as sources from cms_seo_audit_metadata src, ${links.source}
    where src.run_id=(select id from cms_seo_audit_runs where id=${context.bind(id)} and state='complete')
    group by ${links.value} having min(src.ordinal)=max(src.ordinal)`;
}

function mysqlGraph(context: ExpressionContext, id: string, signatureValue: string | null, cachedUrls: string | null) {
  const signature = context.bind(signatureValue);
  const urls = context.bind(cachedUrls);
  const targets = uniqueSources(context, id, true);
  return `select fingerprint.signature,case when fingerprint.signature=${signature} then ${urls} else
    (select coalesce(json_arrayagg(url),json_array()) from (${targets}) targets) end as urls
    from (select case when count(*)*32 <= @@group_concat_max_len then
      sha2(coalesce(group_concat(unhex(sha2(concat(src.ordinal,':',src.signals),256))
        order by src.ordinal separator ''),''),256) end as signature
      from cms_seo_audit_metadata src where src.run_id=(select id from cms_seo_audit_runs
      where id=${context.bind(id)} and state='complete')) fingerprint limit 1`;
}

export async function inboundPages(db: Database, id: string) {
  const live = new Expression(context => "(" + uniqueSources(context, id) + ")");
  if (!("dialect" in db) || db.dialect !== "mysql") return live;
  const previous = snapshots.get(db);
  const cached = previous?.id === id ? previous : undefined;
  const row = await orm(db).table("cms_seo_audit_runs").as("r")
    .join(new Expression(context => "(" + mysqlGraph(context, id, cached?.signature ?? null, null) + ")"),
      "graph", new Expression(() => "true"))
    .project(new Expression(() => "graph.signature,cast(graph.urls as char character set utf8mb4) as urls"))
    .where("id", id).first<{ signature: string | null; urls: string | null }>();
  if (!row?.signature) return live;
  const urls = row.urls ?? cached?.urls;
  if (urls === undefined || urls.length > 128 * 1024) return live;
  const snapshot = { id, signature: row.signature, urls };
  snapshots.set(db, snapshot);
  return new Expression(context => {
    const graph = mysqlGraph(context, id, snapshot.signature, snapshot.urls);
    return `(select cast(item.url as binary) as url,1 as sources from (${graph}) graph,
      json_table(graph.urls, '$[*]' columns(url longtext path '$')) item limit 18446744073709551615)`;
  });
}
