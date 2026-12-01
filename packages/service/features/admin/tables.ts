import { schema } from "@platform/database/schema.ts";

export const adminAccountTable = schema.define("admin_accounts", (t) => [
  t.string("id", 36).primary(),
  t.string("account", 64),
  t.string("email", 320).nullable(),
  t.string("name", 128),
  t.string("password_hash", 256),
  t.string("status", 16),
  t.string("last_login_at", 64).nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["account"], "admin_accounts_account_idx"),
  t.unique(["email"], "admin_accounts_email_idx", "email is not null"),
  t.index(["status"], "admin_accounts_status_idx"),
  t.check("admin_accounts_status_check", "status in ('active','inactive')"),
]);

export const adminSessionTable = schema.define("admin_sessions", (t) => [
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
  t.unique(["token_hash"], "admin_sessions_token_hash_idx"),
  t.index(["account_id", "device_id"], "admin_sessions_account_device_idx"),
  t.index(["account_id", "expires_at"], "admin_sessions_account_expires_idx"),
  t.foreign(["account_id"], "admin_sessions_account_id_fk", "admin_accounts", ["id"], "restrict"),
]);

export const adminAssistantToolCallTable = schema.define("admin_assistant_tool_calls", (t) => [
  t.string("id", 36).primary(),
  t.string("account_id", 36),
  t.string("session_id", 36),
  t.string("kind", 16),
  t.string("expires_at", 64),
  t.text("result_json").nullable(),
  t.index(["expires_at"], "admin_assistant_tool_calls_expires_idx"),
]);

export const adminAssistantBridgeTicketTable = schema.define("admin_assistant_bridge_tickets", (t) => [
  t.string("id", 36).primary(),
  t.string("account_id", 36),
  t.string("session_id", 36),
  t.string("page_instance", 36),
  t.text("origin"),
  t.string("request_hash", 128),
  t.string("expires_at", 64),
  t.string("ticket_hash", 128).nullable(),
  t.string("agent_credential_hash", 128).nullable(),
  t.index(["expires_at"], "admin_assistant_bridge_tickets_expires_idx"),
]);

export const adminAgentRevocationTable = schema.define("admin_agent_revocations", (t) => [
  t.string("credential_id", 36).primary(),
  t.string("revoked_at", 64),
]);

export const adminTables = [
  adminAccountTable, adminSessionTable, adminAssistantToolCallTable, adminAssistantBridgeTicketTable, adminAgentRevocationTable,
] as const;
