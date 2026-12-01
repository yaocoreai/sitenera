import assert from "node:assert/strict";
import { it } from "node:test";
import { format } from "mysql2";
import { createMysqlDatabase, loadMysqlPool } from "@platform/database/mysql.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { entryDefinitionsMatchSql } from "@service/features/cms/entry/entity-layout.ts";

const url = process.env.TEST_MYSQL_URL;

it("initializes MySQL session settings in one round trip while preserving existing modes", { skip: !url }, async () => {
  const createPool = await loadMysqlPool();
  for (const mode of ["", "STRICT_TRANS_TABLES", "ANSI_QUOTES,STRICT_TRANS_TABLES"]) {
    let seed = true;
    const statements: string[] = [];
    const database = createMysqlDatabase(url!, (config) => {
      const pool = createPool(config);
      return {
        async getConnection() {
          const connection = await pool.getConnection();
          if (seed) {
            seed = false;
            await connection.query("set session sql_mode = ?, group_concat_max_len = 4", [mode]);
          }
          const query = connection.query.bind(connection);
          connection.query = (sql, values) => {
            statements.push(sql);
            return query(sql, values);
          };
          return connection;
        },
        end: () => pool.end(),
      };
    }, { max: 1 });
    try {
      const row = await database.prepare('select "item", @@session.sql_mode as mode, @@session.group_concat_max_len = @@max_allowed_packet as full_length from (select 7 as item) items').first<{ item: number; mode: string; full_length: number }>();
      assert.equal(row?.item, 7);
      assert.deepEqual(row?.mode.split(",").sort(), [...new Set([...mode.split(",").filter(Boolean), "ANSI_QUOTES"])].sort());
      assert.equal(row?.full_length, 1);
      await database.prepare("select 1").first();
      assert.equal(statements.length, 3);
      assert.match(statements[0]!, /^set session sql_mode/i);
    } finally {
      await database.close();
    }
  }
});

it("releases a MySQL batch lock after rollback", { skip: !url }, async () => {
  const pool = await loadMysqlPool();
  const first = createMysqlDatabase(url!, pool, { max: 1 });
  const second = createMysqlDatabase(url!, pool, { max: 1 });
  const lock = crypto.randomUUID();
  try {
    await assert.rejects(first.mysqlLockedBatch(lock, () => [
      first.prepare("signal sqlstate '45000' set message_text = 'Rollback fixture'"),
    ], "serializable"), /Rollback fixture/);
    const [result] = await second.mysqlLockedBatch(lock, () => [second.prepare("select 1 as acquired")], "serializable");
    assert.deepEqual(result?.results, [{ acquired: 1 }]);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

it("keeps CMS JSON objects, list membership and Unicode whitespace on MySQL", { skip: !url }, async () => {
  const database = createMysqlDatabase(url!, await loadMysqlPool());
  try {
    const rows = await database.prepare(
      "select json_extract(item.value,'$.name') as name from json_each(?) item " +
      "where json_extract(item.value,'$.name') in (select value from json_each(?))",
    ).bind('[{"name":"one"},{"name":"two"},{"name":"three"}]', '["two","three"]').all();
    assert.deepEqual(rows.results.map(row => (row as { name: string }).name).sort(), ["three", "two"]);
    const row = await database.prepare(
      "select replace(?,char(12288),' ') as normalized, " +
      "exists(select 1 from sqlite_master t where t.type='table' and t.name=?) as first_hit, " +
      "exists(select 1 from sqlite_master where type='table' and name=?) as second_hit",
    ).bind("one\u3000two", "missing_first_fixture", "missing_second_fixture").first();
    assert.deepEqual(row, { normalized: "one two", first_hit: 0, second_hit: 0 });
  } finally {
    await database.close();
  }
});

it("translates SQLite JSON normalization without duplicating bound parameters", () => {
  const sql = translateSqliteSubsetSqlForMysql("select json_extract(doc,'$.entryProperties')=json(?) from modules where id=?");
  assert.doesNotMatch(sql, /\bjson\s*\(/i);
  const bound = format(sql, ['[{"key":"title"}]', 7]);
  assert.match(bound, /cast\(cast\('.*title.*' as json\)/);
  assert.match(bound, /where id=7$/);
});

it("compares CMS entry definitions and preserves JSON scalar types on MySQL", { skip: !url }, async () => {
  const database = createMysqlDatabase(url!, await loadMysqlPool());
  try {
    const fields = [{ key: "title", type: "text" }, { key: "details", type: "object" }];
    const stored = JSON.stringify({ entryProperties: fields }, null, 2);
    const query = database.prepare(`select ${entryDefinitionsMatchSql} as matched from (select ? as fixed_schema_json) module_schema`);
    for (const [expected, matched] of [[fields, 1], [[...fields].reverse(), 0], [[], 0]] as const) {
      assert.deepEqual(await query.bind(JSON.stringify(expected), stored).first(), { matched });
    }
    for (const [document, expected] of [["{}", "object"], ["[]", "array"], ['"abc"', "text"], ["1.5", "real"], ["4", "integer"], ["true", "true"], ["false", "false"], ["null", "null"]]) {
      assert.deepEqual(await database.prepare("select json_type(?) as kind, ? as marker").bind(document, "after").first(), { kind: expected, marker: "after" });
    }
    for (const value of ['"\u6807\u7b7e"', "true", "null", "42"]) {
      assert.deepEqual(await database.prepare("select json(?) as normalized").bind(value).first(), { normalized: value });
    }
  } finally {
    await database.close();
  }
});

it("counts input rows for single and mixed multi-row upserts", { skip: !url }, async () => {
  const db = createMysqlDatabase(url!, await loadMysqlPool());
  try {
    const statements = [
      "create temporary table matrix_upsert_counts (id int primary key, value int)",
      ...["(1, 1)", "(1, 2)", "(1, 2)", "(1, 2), (2, 1)", "(1, 3), (2, 1), (3, 3)"]
        .map(values => "insert into matrix_upsert_counts values " + values + " on conflict(id) do update set value=excluded.value"),
      "drop temporary table matrix_upsert_counts",
    ];
    const results = await db.batch(statements.map(sql => db.prepare(sql)));
    assert.deepEqual(results.slice(1, -1).map(result => result.rowsWritten), [1, 1, 1, 2, 3]);
  } finally {
    await db.close();
  }
});
