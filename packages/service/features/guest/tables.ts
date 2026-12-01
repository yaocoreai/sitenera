import { schema } from "@platform/database/schema.ts";

export const guestAccountTable = schema.define("guest_accounts", (t) => [
  t.string("id", 36).primary(),
  t.string("email", 320).nullable(),
  t.string("name", 128).nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["email"], "guest_accounts_email_idx", "email is not null"),
  t.index(["created_at", "id"], "guest_accounts_created_idx"),
]);

export const guestSessionTable = schema.define("guest_sessions", (t) => [
  t.string("id", 36).primary(),
  t.string("account_id", 36),
  t.string("token_hash", 128),
  t.string("device_id", 96),
  t.string("device_name", 128).nullable(),
  t.string("client_type", 32),
  t.string("ip_address", 64).nullable(),
  t.string("user_agent", 512).nullable(),
  t.string("last_seen_at", 64),
  t.string("expires_at", 64),
  t.string("revoked_at", 64).nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.text("variables").nullable(),
  t.string("access_token_hash", 128).nullable(),
  t.unique(["token_hash"], "guest_sessions_token_hash_idx"),
  t.index(["account_id", "device_id"], "guest_sessions_account_device_idx"),
  t.index(["account_id", "expires_at"], "guest_sessions_account_expires_idx"),
  t.index(["created_at", "id"], "guest_sessions_created_idx"),
  t.index(["last_seen_at"], "guest_sessions_last_seen_idx"),
  t.index(["revoked_at"], "guest_sessions_revoked_idx"),
  t.foreign(["account_id"], "guest_sessions_account_id_fk", "guest_accounts", ["id"], "restrict"),
]);

export const guestTables = [guestAccountTable, guestSessionTable] as const;
