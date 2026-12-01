import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { assertEmptyRetiredMysqlTable, copyConfiguredDatabase } from "../scripts/sync/copy.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { loadMigrations } from "../scripts/db/run.ts";

const root = resolve(import.meta.dirname, "../../..");
const historicalSchema = `CREATE TABLE translation_ui_batch (
  batch_id VARCHAR(36) /* ascii */ NOT NULL,
  locale VARCHAR(32) NOT NULL COLLATE BINARY,
  texts_json TEXT NOT NULL,
  state VARCHAR(16) /* ascii */ NOT NULL,
  next_attempt_at VARCHAR(32) /* ascii */ NOT NULL,
  lease_until VARCHAR(32) /* ascii */,
  updated_at VARCHAR(64) /* ascii */ NOT NULL,
  PRIMARY KEY (batch_id),
  CONSTRAINT translation_ui_batch_state_check CHECK (state in ('queued', 'running', 'failed')),
  CONSTRAINT translation_ui_batch_locale_check CHECK (length(locale) between 1 and 32)
);

CREATE INDEX translation_ui_batch_locale_idx ON translation_ui_batch (locale, state);`;

async function withSource(schema: string, run: (source: string, target: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "sync-legacy-"));
  const source = join(dir, "source.sqlite");
  const target = join(dir, "target.sqlite");
  try {
    const db = new DatabaseSync(source);
    try {
      db.exec(`
        create table database_migration_records (version text, checksum text);
        create table cms_modules (key text, fixed_schema_json text);
        ${schema}
      `);
      const [baseline] = await loadMigrations(root);
      db.prepare("insert into database_migration_records values ('0000', ?)").run(baseline!.checksum);
    } finally {
      db.close();
    }
    const dest = new DatabaseSync(target);
    try {
      dest.exec("create table keep_data (value text); insert into keep_data values ('unchanged')");
    } finally {
      dest.close();
    }
    await run(source, target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function copy(source: string, target: string) {
  return copyConfiguredDatabase(root, "standalone",
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: source },
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: target },
    "translation_ui_batch", "full", "full");
}

it("copies records when the complete historical schema matches", async () => {
  await withSource(historicalSchema, async (source, target) => {
    const db = new DatabaseSync(source);
    db.exec("insert into translation_ui_batch values ('batch-1', 'en', '[]', 'queued', 'now', null, 'now')");
    db.close();
    await copy(source, target);
    const result = new DatabaseSync(target);
    try {
      assert.equal(result.prepare("select texts_json from translation_ui_batch where batch_id = ?").get("batch-1")?.texts_json, "[]");
      assert.ok(result.prepare("select name from sqlite_master where name = ?").get("translation_ui_batch_locale_idx"));
    } finally {
      result.close();
    }
  });
});

const mismatches = {
  "extra column": historicalSchema.replace("  updated_at VARCHAR", "  extra_info TEXT,\n  updated_at VARCHAR"),
  "missing column": historicalSchema.replace("  updated_at VARCHAR(64) /* ascii */ NOT NULL,\n", ""),
  "column type": historicalSchema.replace("texts_json TEXT", "texts_json INTEGER"),
  "collation": historicalSchema.replace("COLLATE BINARY", "COLLATE NOCASE"),
  "nullable constraint": historicalSchema.replace("texts_json TEXT NOT NULL", "texts_json TEXT"),
  "check constraint": historicalSchema.replace("'queued', 'running', 'failed'", "'queued', 'running', 'failed', 'other'"),
  "primary key": historicalSchema.replace("PRIMARY KEY (batch_id)", "PRIMARY KEY (locale)"),
  "missing index": historicalSchema.replace("CREATE INDEX translation_ui_batch_locale_idx ON translation_ui_batch (locale, state);", ""),
  "unique index": historicalSchema.replace("CREATE INDEX", "CREATE UNIQUE INDEX"),
  "extra index": historicalSchema + "\nCREATE INDEX extra_idx ON translation_ui_batch (state);",
  "trigger": historicalSchema + "\nCREATE TRIGGER extra_trigger AFTER INSERT ON translation_ui_batch BEGIN SELECT 1; END;",
};

for (const [name, sourceSchema] of Object.entries(mismatches)) {
  it(`rejects a different ${name} before changing the destination`, async () => {
    await withSource(sourceSchema, async (source, target) => {
      await assert.rejects(copy(source, target), /Source schema differs for translation_ui_batch/);
      const result = new DatabaseSync(target);
      try {
        assert.equal(result.prepare("select value from keep_data").get()?.value, "unchanged");
        assert.equal(result.prepare("select name from sqlite_master where name='translation_ui_batch'").get(), undefined);
      } finally {
        result.close();
      }
    });
  });
}

it("rejects a non-SQLite target before connecting to it", async () => {
  await withSource(historicalSchema, async source => {
    await assert.rejects(copyConfiguredDatabase(root, "standalone",
      { DATABASE_DRIVER: "sqlite", DATABASE_FILE: source },
      { DATABASE_DRIVER: "mysql", DATABASE_URL: "mysql://unused@127.0.0.1/unused" },
      "translation_ui_batch", "full", "full"), /Cannot preserve translation_ui_batch schema on a non-SQLite target/);
  });
});

for (const [structure, data] of [["full", undefined], ["incremental", "incremental"], [undefined, "full"]] as const) {
  it(`preserves an incompatible target for structure=${structure} data=${data}`, async () => {
    await withSource(historicalSchema, async (source, target) => {
      const dest = new DatabaseSync(target);
      dest.exec(historicalSchema.replace("texts_json TEXT", "texts_json INTEGER"));
      dest.exec("insert into translation_ui_batch values ('existing', 'en', 123, 'queued', 'now', null, 'now')");
      dest.close();
      await assert.rejects(copyConfiguredDatabase(root, "standalone",
        { DATABASE_DRIVER: "sqlite", DATABASE_FILE: source },
        { DATABASE_DRIVER: "sqlite", DATABASE_FILE: target },
        "translation_ui_batch", structure, data), /Target schema differs for translation_ui_batch/);
      const result = new DatabaseSync(target);
      try {
        assert.equal(result.prepare("select texts_json from translation_ui_batch where batch_id='existing'").get()?.texts_json, 123);
      } finally {
        result.close();
      }
    });
  });
}

it("only permits skipping the known empty retired MySQL table", async () => {
  let count = 0;
  let columns = ["batch_id", "locale", "texts_json", "state", "next_attempt_at", "lease_until", "updated_at"];
  const db = {
    prepare(query: string) {
      return {
        bind() { return this; },
        async all() { return { results: columns.map(name => ({ name })) }; },
        async first() { if (!query.includes("count")) throw new Error("unexpected query"); return { count }; },
      };
    },
  } as unknown as Database;
  await assertEmptyRetiredMysqlTable(db);
  count = 1;
  await assert.rejects(assertEmptyRetiredMysqlTable(db), /contains data/);
  count = 0;
  columns = [...columns, "extra"];
  await assert.rejects(assertEmptyRetiredMysqlTable(db), /Unexpected retired/);
});
