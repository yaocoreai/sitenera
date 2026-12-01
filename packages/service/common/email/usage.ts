import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";

export type EmailUsageStore = Readonly<{
  record(purpose: string, at: string): Promise<void>;
  list(): Promise<EmailUsageSnapshot>;
}>;

export type EmailUsageRow = Readonly<{
  key: string;
  sends: number;
  updatedAt: string;
}>;

export type EmailUsageSnapshot = Readonly<{
  stats: Readonly<{
    sends: number;
    purposes: number;
    lastSentAt: string | null;
  }>;
  purposes: readonly EmailUsageRow[];
}>;

type UsageRow = {
  purpose_key: string;
  sends: number;
  updated_at: string;
};

export function createEmailUsageStore(open: () => Promise<Database>): EmailUsageStore {
  return {
    async record(purpose, at) {
      const database = await open();
      const db = orm(database);
      await db
        .table("email_send_usage")
        .insertValues(
          ["purpose_key", "sends", "created_at", "updated_at"],
          "(?, 1, ?, ?)",
          purpose,
          at,
          at,
        )
        .onConflictRaw(
          "(purpose_key) do update set\n           sends = email_send_usage.sends + 1,\n           updated_at = case when excluded.updated_at > email_send_usage.updated_at then excluded.updated_at else email_send_usage.updated_at end",
        )
        .run();
    },
    async list() {
      const database = await open();
      const db = orm(database);
      const listed = await db
        .table("email_send_usage")
        .select("purpose_key", "sends", "updated_at")
        .orderBy("purpose_key")
        .getResult<UsageRow>();
      const purposes = listed.results.map((row) => Object.freeze({
        key: row.purpose_key,
        sends: Number(row.sends),
        updatedAt: row.updated_at,
      }));
      const sends = purposes.reduce((total, row) => total + row.sends, 0);
      const lastSentAt = purposes.reduce<string | null>((latest, row) => {
        if (latest === null || row.updatedAt > latest) return row.updatedAt;
        return latest;
      }, null);
      return Object.freeze({
        stats: Object.freeze({
          sends,
          purposes: purposes.length,
          lastSentAt,
        }),
        purposes: Object.freeze(purposes),
      });
    },
  };
}
