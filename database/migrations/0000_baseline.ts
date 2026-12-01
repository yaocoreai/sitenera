import { schema } from "@platform/database/schema.ts";

export default [
  schema.create("database_migration_records", t => {
    t.string("version", 4).primary();
    t.text("name");
    t.text("checksum");
    t.integer("execution_ms");
    t.string("applied_at", 64);
    t.index(["applied_at","version"], "database_migration_records_applied_idx");
  }),
  schema.create("database_migration_lock", t => {
    t.string("lock_key", 16).primary();
    t.text("owner_id");
    t.text("expires_at");
    t.text("updated_at");
    t.check("database_migration_lock_key_check", "lock_key = 'schema'");
  }),
  schema.create("database_seed_records", t => {
    t.string("seed_key", 160).primary();
    t.text("checksum");
    t.text("applied_at");
    t.check("database_seed_records_key_check", "length(seed_key) between 1 and 160 and lower(seed_key) = seed_key");
    t.check("database_seed_records_checksum_check", "length(checksum) between 8 and 128");
  }),
  schema.create("config_records", t => {
    t.string("id", 36).primary();
    t.string("key", 240);
    t.text("value_raw");
    t.text("encoding");
    t.text("visibility").default("private");
    t.integer("version");
    t.text("created_at");
    t.text("created_by").nullable();
    t.text("updated_at");
    t.text("updated_by").nullable();
    t.string("deleted_at", 64).nullable();
    t.text("deleted_by").nullable();
    t.unique(["key"], "config_records_key_idx");
    t.index(["deleted_at","key"], "config_records_deleted_at_key_idx");
    t.check("config_records_key_length_check", "length(key) between 1 and 240");
    t.check("config_records_visibility_check", "visibility in ('private', 'public')");
  }),
  schema.create("enum_catalogs", t => {
    t.string("key", 64).primary();
    t.text("visibility").default("private");
    t.integer("revision").default(1);
    t.text("updated_at").nullable();
    t.text("updated_by").nullable();
    t.check("enum_catalogs_key_check", "length(key) between 1 and 64 and lower(key) = key");
    t.check("enum_catalogs_visibility_check", "visibility in ('private', 'public')");
    t.check("enum_catalogs_revision_check", "revision >= 1");
  }),
  schema.create("enum_records", t => {
    t.string("key", 64);
    t.string("code", 128);
    t.text("label");
    t.string("parent_key", 64).nullable();
    t.string("parent_code", 128).nullable();
    t.string("status", 16).default("active");
    t.integer("sort_order").default(0);
    t.primary("key", "code");
    t.index(["key","status","sort_order","code"], "enum_records_list_idx");
    t.index(["key","parent_key","parent_code","status","sort_order","code"], "enum_records_parent_list_idx");
    t.index(["parent_key","parent_code"], "enum_records_parent_fk_idx");
    t.foreign(["key"], "enum_records_catalog_fk", "enum_catalogs", ["key"]);
    t.foreign(["parent_key","parent_code"], "enum_records_parent_fk", "enum_records", ["key","code"]);
    t.check("enum_records_key_check", "length(key) between 1 and 64 and lower(key) = key");
    t.check("enum_records_code_check", "length(code) between 1 and 128 and lower(code) = code");
    t.check("enum_records_label_check", "length(label) between 1 and 255");
    t.check("enum_records_parent_check", "(parent_key is null and parent_code is null) or (parent_key is not null and parent_code is not null)");
    t.check("enum_records_status_check", "status in ('active', 'inactive')");
  }),
  schema.create("queue_job_definitions", t => {
    t.string("definition_kind", 16);
    t.string("definition_key", 512);
    t.integer("revision");
    t.text("checksum");
    t.text("definition_json");
    t.string("status", 32);
    t.string("updated_at", 64);
    t.primary("definition_kind", "definition_key");
    t.index(["status","definition_kind","definition_key"], "queue_job_definitions_status_idx");
    t.check("queue_job_definitions_kind_check", "definition_kind in ('queue','job','event','subscriber','schedule')");
    t.check("queue_job_definitions_status_check", "status in ('active','retired')");
    t.check("queue_job_definitions_revision_check", "revision >= 1");
  }),
  schema.create("queue_job_records", t => {
    t.string("id", 255).primary();
    t.string("queue_key", 512).ascii();
    t.string("job_key", 512).ascii();
    t.text("payload");
    t.integer("payload_version").default(1);
    t.string("status", 32);
    t.string("dedupe_key", 512).nullable().ascii();
    t.string("idempotency_key", 512).nullable().ascii();
    t.text("intent_fingerprint").nullable();
    t.text("parent_job_id").nullable();
    t.string("run_at", 64);
    t.string("available_at", 64);
    t.string("not_after", 64).nullable();
    t.integer("retry_limit");
    t.integer("attempt_count");
    t.text("replay_safety").default("idempotent");
    t.string("dispatch_claim_id", 36).nullable().ascii();
    t.text("current_attempt_id").nullable();
    t.string("lease_until", 64).nullable();
    t.text("trace_id").nullable();
    t.text("dispatched_at").nullable();
    t.string("completed_at", 64).nullable();
    t.string("cleanup_due_at", 64).nullable();
    t.text("error_message").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["cleanup_due_at","id"], "queue_job_records_cleanup_due_idx", "cleanup_due_at is not null");
    t.unique(["queue_key","job_key","dedupe_key"], "queue_job_records_active_dedupe_idx", "dedupe_key is not null and status in ('recorded','dispatch_failed','dispatching','dispatched','running','consume_failed','unknown_outcome')");
    t.unique(["job_key","idempotency_key"], "queue_job_records_idempotency_idx", "idempotency_key is not null");
    t.index(["status","available_at","created_at","id"], "queue_job_records_dispatch_order_idx", "status in ('recorded', 'dispatch_failed', 'consume_failed')");
    t.index(["available_at","created_at","id"], "queue_job_records_ready_idx", "status in ('recorded', 'dispatch_failed', 'consume_failed')");
    t.index(["status","not_after","id"], "queue_job_records_expiry_idx", "not_after is not null and status in ('recorded', 'dispatch_failed', 'dispatching', 'dispatched', 'consume_failed')");
    t.index(["status","available_at","updated_at","id"], "queue_job_records_consume_idx", "status in ('dispatched', 'consume_failed')");
    t.index(["status","available_at","updated_at"], "queue_job_records_stale_dispatch_idx", "status in ('dispatching','dispatched')");
    t.index(["status","lease_until","id"], "queue_job_records_running_lease_idx", "status = 'running'");
    t.index(["status","completed_at","id"], "queue_job_records_completed_idx", "status = 'completed'");
    t.index(["queue_key","status"], "queue_job_records_queue_status_idx");
    t.index(["queue_key","status","job_key","dedupe_key"], "queue_job_records_dedupe_idx");
    t.index(["updated_at","status"], "queue_job_records_updated_idx");
    t.index(["created_at","id"], "queue_job_records_created_idx");
    t.index(["job_key","created_at","id"], "queue_job_records_job_created_idx");
    t.index(["dispatch_claim_id","status","created_at","id"], "queue_job_records_claim_idx");
    t.index(["job_key","status","updated_at","id"], "queue_job_records_job_status_idx");
    t.check("queue_job_records_replay_safety_check", "replay_safety in ('safe','idempotent','manual')");
  }),
  schema.create("queue_job_attempts", t => {
    t.string("id", 36).primary();
    t.string("job_id", 255);
    t.string("status", 32);
    t.text("started_at");
    t.text("finished_at").nullable();
    t.text("error_message").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["job_id"], "queue_job_attempts_job_idx");
    t.index(["status"], "queue_job_attempts_status_idx");
  }),
  schema.create("queue_completion_counts", t => {
    t.string("scope", 16);
    t.string("scope_key", 512);
    t.integer("total");
    t.text("updated_at");
    t.primary("scope", "scope_key");
    t.check("queue_completion_counts_scope_check", "scope in ('job','event','schedule')");
    t.check("queue_completion_counts_total_check", "total >= 0");
  }),
  schema.create("event_log", t => {
    t.string("id", 36).primary();
    t.string("event_key", 512).ascii();
    t.integer("event_version").default(1);
    t.text("payload");
    t.text("delivery_plan");
    t.string("status", 32);
    t.string("dedupe_key", 512).nullable();
    t.text("occurred_at");
    t.string("terminal_at", 64).nullable();
    t.string("cleanup_due_at", 64).nullable();
    t.text("trace_id").nullable();
    t.string("created_at", 64);
    t.index(["cleanup_due_at","id"], "event_log_cleanup_due_idx", "cleanup_due_at is not null");
    t.index(["status","terminal_at","id"], "event_log_retention_idx");
    t.unique(["event_key","dedupe_key"], "event_log_dedupe_idx", "dedupe_key is not null");
    t.index(["status","created_at","id"], "event_log_status_idx");
    t.index(["status","created_at","id"], "event_log_completed_idx", "status = 'completed'");
    t.index(["event_key"], "event_log_event_key_idx");
  }),
  schema.create("event_deliveries", t => {
    t.string("id", 36).primary();
    t.string("event_id", 36);
    t.string("subscriber_key", 512).ascii();
    t.string("queue_key", 512).ascii();
    t.string("status", 32);
    t.integer("retry_limit");
    t.integer("attempt_count");
    t.string("available_at", 64);
    t.string("dispatch_claim_id", 36).nullable().ascii();
    t.text("current_attempt_id").nullable();
    t.string("lease_until", 64).nullable();
    t.text("dispatched_at").nullable();
    t.text("handled_at").nullable();
    t.text("error_message").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["event_id","subscriber_key"], "event_deliveries_event_subscriber_idx");
    t.index(["status"], "event_deliveries_status_idx");
    t.index(["status","available_at","created_at","id"], "event_deliveries_dispatch_order_idx", "status in ('recorded', 'dispatch_failed', 'consume_failed')");
    t.index(["available_at","created_at","id"], "event_deliveries_ready_idx", "status in ('recorded', 'dispatch_failed', 'consume_failed')");
    t.index(["status","available_at","updated_at","id"], "event_deliveries_consume_idx", "status in ('dispatched', 'consume_failed')");
    t.index(["status","available_at","updated_at"], "event_deliveries_stale_dispatch_idx", "status in ('dispatching','dispatched')");
    t.index(["status","lease_until","id"], "event_deliveries_running_lease_idx", "status = 'running'");
    t.index(["event_id","created_at","id"], "event_deliveries_event_idx");
    t.index(["subscriber_key","status"], "event_deliveries_subscriber_status_idx");
    t.index(["dispatch_claim_id","status","created_at","id"], "event_deliveries_claim_idx");
    t.index(["created_at","id"], "event_deliveries_created_idx");
  }),
  schema.create("event_delivery_attempts", t => {
    t.string("id", 36).primary();
    t.string("delivery_id", 36);
    t.string("status", 32);
    t.string("replay_safety", 16).nullable();
    t.text("started_at");
    t.text("finished_at").nullable();
    t.text("error_message").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["delivery_id"], "event_delivery_attempts_delivery_idx");
    t.index(["status"], "event_delivery_attempts_status_idx");
  }),
  schema.create("schedule_definitions", t => {
    t.string("schedule_key", 512).primary();
    t.integer("revision");
    t.integer("enabled");
    t.integer("paused").default(0);
    t.integer("interval_seconds");
    t.text("anchor_at");
    t.string("next_run_at", 64);
    t.text("last_scheduled_at").nullable();
    t.text("updated_at");
    t.index(["enabled","next_run_at","schedule_key"], "schedule_definitions_due_idx");
  }),
  schema.create("schedule_runs", t => {
    t.string("id", 36).primary();
    t.string("schedule_key", 512);
    t.string("scheduled_at", 64);
    t.text("trigger_source");
    t.string("status", 32);
    t.integer("attempt_count").default(0);
    t.text("current_attempt_id").nullable();
    t.string("attempt_replay_safety", 16).nullable();
    t.string("replay_safety_attempt_id", 36).nullable();
    t.string("lease_until", 64).nullable();
    t.string("completed_at", 64).nullable();
    t.text("error_message").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["schedule_key","scheduled_at"], "schedule_runs_schedule_scheduled_idx");
    t.index(["schedule_key"], "schedule_runs_schedule_idx");
    t.index(["status","updated_at","id"], "schedule_runs_status_idx");
    t.index(["created_at","id"], "schedule_runs_created_idx");
    t.index(["status","lease_until","id"], "schedule_runs_running_lease_idx", "status = 'running'");
    t.index(["status","completed_at","id"], "schedule_runs_completed_idx", "status = 'completed'");
  }),
  schema.create("translation_effects", t => {
    t.string("key", 628).binary();
    t.string("locale", 32).binary();
    t.integer("revision");
    t.integer("removed");
    t.integer("notify_records").default(0);
    t.string("updated_at", 64).ascii();
    t.string("claimed_until", 64).nullable().ascii();
    t.string("claim_id", 36).nullable().ascii();
    t.primary("key", "locale");
    t.index(["updated_at","key","locale"], "translation_effects_updated_idx");
    t.index(["claimed_until","updated_at"], "translation_effects_claimed_idx");
    t.check("translation_effects_removed_check", "removed in (0, 1)");
    t.check("translation_effects_notify_records_check", "notify_records in (0, 1)");
    t.check("translation_effects_revision_check", "revision >= 1");
  }),
  schema.create("translation_work", t => {
    t.string("key", 628).binary();
    t.string("locale", 32).binary();
    t.string("group_key", 64).binary();
    t.integer("source_version");
    t.string("attempt_id", 36);
    t.string("state", 16);
    t.integer("attempt_count");
    t.string("next_attempt_at", 32).ascii();
    t.string("lease_until", 32).ascii().nullable();
    t.string("last_error", 1000).nullable();
    t.text("updated_at");
    t.primary("key", "locale");
    t.index(["next_attempt_at","key","locale"], "translation_work_next_attempt_at_idx");
    t.index(["group_key","locale","state"], "translation_work_group_locale_idx");
    t.index(["state","lease_until"], "translation_work_state_lease_idx");
    t.check("translation_work_state_check", "state in ('queued', 'running', 'retry_wait', 'failed')");
    t.check("translation_work_version_check", "source_version >= 1 and attempt_count >= 1");
  }),
  schema.create("translation_records", t => {
    t.string("key", 628).binary();
    t.string("locale", 32).binary();
    t.text("value_json");
    t.integer("revision").default(1);
    t.text("created_at");
    t.text("updated_at");
    t.string("source_checksum", 64).nullable().ascii().binary();
    t.integer("source_version").nullable();
    t.string("origin", 16).nullable().ascii().binary();
    t.primary("key", "locale");
    t.index(["locale","key"], "translation_records_locale_key_idx");
    t.check("translation_records_key_length_check", "length(key) between 1 and 628");
    t.check("translation_records_locale_length_check", "length(locale) between 1 and 32");
    t.check("translation_records_revision_check", "revision >= 1");
    t.check("translation_records_source_checksum_check", "source_checksum is null or length(source_checksum) = 64");
    t.check("translation_records_source_version_check", "source_version is null or source_version >= 1");
    t.check("translation_records_origin_check", "origin is null or origin in ('translated', 'copied')");
  }),
  schema.create("translation_sources", t => {
    t.string("key", 628).binary();
    t.string("group_key", 64).binary();
    t.string("source_locale", 32).binary();
    t.text("source_json");
    t.string("checksum", 64).ascii().binary();
    t.integer("version");
    t.text("updated_at");
    t.text("context").nullable();
    t.primary("key");
    t.index(["group_key","key"], "translation_sources_group_key_key_idx");
    t.check("translation_sources_key_length_check", "length(key) between 1 and 628");
    t.check("translation_sources_group_key_length_check", "length(group_key) between 1 and 64");
    t.check("translation_sources_source_locale_length_check", "length(source_locale) between 1 and 32");
    t.check("translation_sources_checksum_check", "length(checksum) = 64");
    t.check("translation_sources_version_check", "version >= 1");
  }),
  schema.create("translation_groups", t => {
    t.string("group_key", 64).binary();
    t.string("source_locale", 32).nullable().binary();
    t.text("updated_at");
    t.integer("declaration_revision").nullable();
    t.string("clearing_token", 36).nullable().ascii();
    t.primary("group_key");
    t.check("translation_groups_group_key_length_check", "length(group_key) between 1 and 64");
  }),
  schema.create("translation_group_locales", t => {
    t.string("group_key", 64).binary();
    t.string("locale", 32).binary();
    t.string("removed_at", 64).nullable();
    t.primary("group_key", "locale");
    t.index(["removed_at"], "translation_group_locales_removed_at_idx");
    t.check("translation_group_locales_group_key_length_check", "length(group_key) between 1 and 64");
    t.check("translation_group_locales_locale_length_check", "length(locale) between 1 and 32");
  }),
  schema.create("challenge_slider", t => {
    t.string("id", 36).primary();
    t.string("operation_id", 36);
    t.string("scene", 128);
    t.string("method", 16);
    t.text("payload_ciphertext");
    t.string("status", 16);
    t.integer("attempt_count").default(0);
    t.string("replacement_id", 36).nullable();
    t.string("expires_at", 64);
    t.text("created_at");
    t.text("consumed_at").nullable();
    t.unique(["operation_id"], "challenge_slider_operation_idx");
    t.index(["status","expires_at"], "challenge_slider_status_expiry_idx");
    t.unique(["replacement_id"], "challenge_slider_replacement_idx", "replacement_id is not null");
    t.check("challenge_slider_method_check", "method in ('slider-only','slider')");
    t.check("challenge_slider_status_check", "status in ('pending','consumed','locked','expired','superseded')");
    t.check("challenge_slider_attempt_count_check", "attempt_count between 0 and 5");
  }),
  schema.create("challenge_code", t => {
    t.string("id", 36).primary();
    t.string("operation_id", 36).nullable();
    t.string("scene", 128);
    t.string("method", 16);
    t.string("subject_hash", 64);
    t.text("subject_ciphertext");
    t.text("code_hash");
    t.string("status", 16);
    t.integer("attempt_count").default(0);
    t.string("replacement_id", 36).nullable();
    t.string("expires_at", 64);
    t.string("retry_at", 64);
    t.string("created_at", 64);
    t.text("sent_at").nullable();
    t.text("consumed_at").nullable();
    t.unique(["operation_id"], "challenge_code_operation_idx", "operation_id is not null");
    t.index(["method","subject_hash","scene","created_at"], "challenge_code_subject_scene_created_idx");
    t.index(["status","expires_at"], "challenge_code_status_expiry_idx");
    t.unique(["replacement_id"], "challenge_code_replacement_idx", "replacement_id is not null");
    t.check("challenge_code_method_check", "method in ('email')");
    t.check("challenge_code_status_check", "status in ('pending','consumed','locked','expired','superseded')");
    t.check("challenge_code_attempt_count_check", "attempt_count between 0 and 5");
  }),
  schema.create("challenge_ticket", t => {
    t.string("token_hash", 64).primary();
    t.string("challenge_id", 36);
    t.string("scene", 128);
    t.string("method", 16);
    t.text("subject_hash").nullable();
    t.text("token_ciphertext");
    t.string("status", 16);
    t.string("expires_at", 64);
    t.text("created_at");
    t.text("consumed_at").nullable();
    t.unique(["challenge_id"], "challenge_ticket_challenge_idx");
    t.index(["status","expires_at"], "challenge_ticket_status_expiry_idx");
    t.check("challenge_ticket_status_check", "status in ('pending','consumed','expired')");
  }),
  schema.create("challenge_code_cooldown", t => {
    t.string("method", 16);
    t.string("subject_hash", 64);
    t.string("scene", 128);
    t.text("operation_id");
    t.string("retry_at", 64);
    t.text("updated_at");
    t.primary("method", "subject_hash", "scene");
    t.index(["retry_at"], "challenge_code_cooldown_retry_idx");
  }),
  schema.create("guest_accounts", t => {
    t.string("id", 36).primary();
    t.string("email", 320).nullable();
    t.string("name", 128).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["email"], "guest_accounts_email_idx", "email is not null");
    t.index(["created_at","id"], "guest_accounts_created_idx");
  }),
  schema.create("guest_sessions", t => {
    t.string("id", 36).primary();
    t.string("account_id", 36);
    t.string("token_hash", 128);
    t.string("device_id", 96);
    t.string("device_name", 128).nullable();
    t.string("client_type", 32);
    t.string("ip_address", 64).nullable();
    t.string("user_agent", 512).nullable();
    t.string("last_seen_at", 64);
    t.string("expires_at", 64);
    t.string("revoked_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.text("variables").nullable();
    t.string("access_token_hash", 128).nullable();
    t.unique(["token_hash"], "guest_sessions_token_hash_idx");
    t.index(["account_id","device_id"], "guest_sessions_account_device_idx");
    t.index(["account_id","expires_at"], "guest_sessions_account_expires_idx");
    t.index(["created_at","id"], "guest_sessions_created_idx");
    t.index(["last_seen_at"], "guest_sessions_last_seen_idx");
    t.index(["revoked_at"], "guest_sessions_revoked_idx");
    t.foreign(["account_id"], "guest_sessions_account_id_fk", "guest_accounts", ["id"], "restrict");
  }),
  schema.create("admin_accounts", t => {
    t.string("id", 36).primary();
    t.string("account", 64);
    t.string("email", 320).nullable();
    t.string("name", 128);
    t.string("password_hash", 256);
    t.string("status", 16);
    t.string("last_login_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["account"], "admin_accounts_account_idx");
    t.unique(["email"], "admin_accounts_email_idx", "email is not null");
    t.index(["status"], "admin_accounts_status_idx");
    t.check("admin_accounts_status_check", "status in ('active','inactive')");
  }),
  schema.create("admin_sessions", t => {
    t.string("id", 36).primary();
    t.string("account_id", 36);
    t.string("token_hash", 128);
    t.string("device_id", 96);
    t.string("device_name", 128).nullable();
    t.string("client_type", 32);
    t.string("ip_address", 64).nullable();
    t.string("user_agent", 512).nullable();
    t.string("last_seen_at", 64);
    t.string("expires_at", 64);
    t.string("revoked_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.text("variables").nullable();
    t.string("access_token_hash", 128).nullable();
    t.unique(["token_hash"], "admin_sessions_token_hash_idx");
    t.index(["account_id","device_id"], "admin_sessions_account_device_idx");
    t.index(["account_id","expires_at"], "admin_sessions_account_expires_idx");
    t.foreign(["account_id"], "admin_sessions_account_id_fk", "admin_accounts", ["id"], "restrict");
  }),
  schema.create("admin_assistant_tool_calls", t => {
    t.string("id", 36).primary();
    t.string("account_id", 36);
    t.string("session_id", 36);
    t.string("kind", 16);
    t.string("expires_at", 64);
    t.text("result_json").nullable();
    t.index(["expires_at"], "admin_assistant_tool_calls_expires_idx");
  }),
  schema.create("admin_assistant_bridge_tickets", t => {
    t.string("id", 36).primary();
    t.string("account_id", 36);
    t.string("session_id", 36);
    t.string("page_instance", 36);
    t.text("origin");
    t.string("request_hash", 128);
    t.string("expires_at", 64);
    t.string("ticket_hash", 128).nullable();
    t.string("agent_credential_hash", 128).nullable();
    t.index(["expires_at"], "admin_assistant_bridge_tickets_expires_idx");
  }),
  schema.create("admin_agent_revocations", t => {
    t.string("credential_id", 36).primary();
    t.string("revoked_at", 64);
  }),
  schema.create("member_accounts", t => {
    t.string("id", 36).primary();
    t.string("account", 64);
    t.string("email", 320).nullable();
    t.string("name", 128);
    t.string("password_hash", 256);
    t.string("status", 16);
    t.string("last_login_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["account"], "member_accounts_account_idx");
    t.unique(["email"], "member_accounts_email_idx", "email is not null");
    t.index(["status"], "member_accounts_status_idx");
    t.index(["created_at","id"], "member_accounts_created_idx");
    t.check("member_accounts_status_check", "status in ('active','inactive')");
  }),
  schema.create("member_sessions", t => {
    t.string("id", 36).primary();
    t.string("account_id", 36);
    t.string("token_hash", 128);
    t.string("device_id", 96);
    t.string("device_name", 128).nullable();
    t.string("client_type", 32);
    t.string("ip_address", 64).nullable();
    t.string("user_agent", 512).nullable();
    t.string("last_seen_at", 64);
    t.string("expires_at", 64);
    t.string("revoked_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.text("variables").nullable();
    t.string("access_token_hash", 128).nullable();
    t.unique(["token_hash"], "member_sessions_token_hash_idx");
    t.index(["account_id","device_id"], "member_sessions_account_device_idx");
    t.index(["account_id","expires_at"], "member_sessions_account_expires_idx");
    t.index(["created_at","id"], "member_sessions_created_idx");
    t.index(["last_seen_at"], "member_sessions_last_seen_idx");
    t.index(["revoked_at"], "member_sessions_revoked_idx");
    t.foreign(["account_id"], "member_sessions_account_id_fk", "member_accounts", ["id"], "restrict");
  }),
  schema.create("member_identities", t => {
    t.string("id", 36).primary();
    t.string("identity_id", 36);
    t.string("guest_account_id", 36).nullable();
    t.string("member_account_id", 36).nullable();
    t.string("admin_account_id", 36).nullable();
    t.string("match", 8);
    t.string("created_at", 64);
    t.index(["identity_id"], "member_identities_identity_idx");
    t.unique(["guest_account_id"], "member_identities_guest_account_idx", "guest_account_id is not null");
    t.unique(["member_account_id"], "member_identities_member_account_idx", "member_account_id is not null");
    t.unique(["admin_account_id"], "member_identities_admin_account_idx", "admin_account_id is not null");
    t.foreign(["guest_account_id"], "member_identities_guest_account_id_fk", "guest_accounts", ["id"], "cascade");
    t.foreign(["member_account_id"], "member_identities_member_account_id_fk", "member_accounts", ["id"], "cascade");
    t.foreign(["admin_account_id"], "member_identities_admin_account_id_fk", "admin_accounts", ["id"], "cascade");
    t.check("member_identities_match_check", "\"match\" = 'email'");
    t.check("member_identities_subject_check", "(guest_account_id is not null and member_account_id is null and admin_account_id is null) or (guest_account_id is null and member_account_id is not null and admin_account_id is null) or (guest_account_id is null and member_account_id is null and admin_account_id is not null)");
  }),
  schema.create("cms_seo_audit_runs", t => {
    t.string("id", 36).primary().ascii();
    t.string("started_at", 32);
    t.string("completed_at", 32).nullable();
    t.string("state", 16);
    t.integer("active_slot").nullable();
    t.integer("total");
    t.text("failure").nullable();
    t.unique(["active_slot"], "cms_seo_audit_runs_active_idx");
  }),
  schema.create("cms_seo_audit_pages", t => {
    t.string("run_id", 36).ascii();
    t.integer("ordinal");
    t.integer("parent_ordinal").nullable();
    t.text("url");
    t.string("kind", 16);
    t.text("alternates");
    t.string("checked_at", 32).nullable();
    t.text("issues").nullable();
    t.integer("issue_count").default(0);
    t.integer("status_code").nullable();
    t.text("title").nullable();
    t.primary("run_id", "ordinal");
    t.foreign(["run_id"], "cms_seo_audit_pages_run_fk", "cms_seo_audit_runs", ["id"], "cascade");
  }),
  schema.create("cms_seo_audit_metadata", t => {
    t.string("run_id", 36).ascii();
    t.integer("ordinal");
    t.text("description");
    t.text("signals");
    t.primary("run_id", "ordinal");
    t.foreign(["run_id","ordinal"], "cms_seo_audit_metadata_page_fk", "cms_seo_audit_pages", ["run_id","ordinal"], "cascade");
  }),
  schema.create("cms_seo_audit_rechecks", t => {
    t.string("run_id", 36).primary().ascii();
    t.string("token", 36);
    t.text("ordinals");
    t.integer("position");
    t.foreign(["run_id"], "cms_seo_audit_rechecks_run_fk", "cms_seo_audit_runs", ["id"], "cascade");
  }),
  schema.create("cms_route_redirects", t => {
    t.string("id", 36).ascii().primary();
    t.string("host", 255).nullable().ascii();
    t.string("from_path", 686);
    t.string("to_path", 2048);
    t.integer("status_code").default(302);
    t.string("remark", 500).nullable();
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["from_path"], "cms_route_redirects_global_path_idx", "host is null");
    t.unique(["host","from_path"], "cms_route_redirects_host_path_idx", "host is not null");
    t.index(["host"], "cms_route_redirects_host_idx");
    t.index(["status"], "cms_route_redirects_status_idx");
    t.index(["from_path"], "cms_route_redirects_from_path_idx");
    t.check("cms_route_redirects_status_check", "status in ('active','inactive')");
    t.check("cms_route_redirects_status_code_check", "status_code in (301, 302)");
  }),
  schema.create("cms_files", t => {
    t.string("id", 36).ascii().primary();
    t.string("domain_id", 36).nullable().ascii();
    t.string("path", 512);
    t.text("content_json");
    t.string("content_type", 255).nullable().ascii();
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["path"], "cms_files_global_path_idx", "domain_id is null");
    t.unique(["domain_id","path"], "cms_files_domain_path_idx", "domain_id is not null");
    t.index(["domain_id"], "cms_files_domain_id_idx");
    t.index(["status","path"], "cms_files_status_path_idx");
    t.index(["path","id"], "cms_files_path_idx");
    t.check("cms_files_status_check", "status in ('active','inactive')");
  }),
  schema.create("cms_modules", t => {
    t.string("id", 36).ascii().primary();
    t.string("parent_key", 128).nullable().ascii();
    t.string("key", 128).ascii();
    t.string("name", 128);
    t.string("group_key", 64).ascii();
    t.string("type", 16).ascii();
    t.string("visibility", 16).ascii().default("public");
    t.string("route_prefix", 255);
    t.string("default_template_key", 128).nullable().ascii();
    t.text("fixed_schema_json").default("{}");
    t.integer("entry_epoch").default(0);
    t.integer("translation_generation").default(0);
    t.integer("translation_applied").default(0);
    t.text("translation_attempted_at").nullable();
    t.text("properties_json").default("{}");
    t.integer("sort_order").default(0);
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["key"], "cms_modules_key_idx");
    t.index(["parent_key","status"], "cms_modules_parent_status_idx");
    t.index(["sort_order","key"], "cms_modules_sort_order_idx");
    t.index(["group_key"], "cms_modules_group_key_idx");
    t.foreign(["parent_key"], "cms_modules_parent_fk", "cms_modules", ["key"]);
    t.check("cms_modules_type_check", "type in ('model','page')");
    t.check("cms_modules_visibility_check", "visibility in ('public','private') and (type <> 'page' or visibility = 'public')");
  }),
  schema.create("cms_index_search", t => {
    t.string("owner_id", 36).ascii();
    t.string("locale", 32).ascii();
    t.string("field_key", 128).ascii();
    t.integer("position");
    t.text("search_text");
    t.primary("owner_id", "locale", "field_key", "position");
    t.index(["locale","owner_id","field_key"], "cms_index_search_locale_idx");
  }),
  schema.create("cms_index_references", t => {
    t.string("owner_type", 32).ascii();
    t.string("owner_id", 128).ascii();
    t.string("field_key", 128).ascii();
    t.string("locale", 32).ascii();
    t.string("path", 2048).ascii();
    t.string("resource_type", 64).ascii();
    t.string("resource_id", 128).ascii();
    t.string("reference_key", 512).nullable().ascii();
    t.primary("owner_type", "owner_id", "field_key", "locale", "path", "resource_type", "resource_id");
    t.index(["resource_type","resource_id"], "cms_index_references_target_idx");
    t.index(["resource_type","resource_id","owner_type","field_key","locale","owner_id"], "cms_index_references_category_idx");
  }),
  schema.create("cms_pages", t => {
    t.string("id", 36).ascii().primary();
    t.string("module_id", 36).ascii();
    t.string("route_prefix", 255);
    t.string("route_key", 255);
    t.string("route_path", 512);
    t.string("template_key", 128).ascii();
    t.text("content_json").default("{}");
    t.string("status", 16).ascii();
    t.string("remark", 500).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["route_path"], "cms_pages_route_path_idx");
    t.index(["module_id","status","route_path"], "cms_pages_module_idx");
    t.index(["template_key"], "cms_pages_template_key_idx");
    t.foreign(["module_id"], "cms_pages_module_fk", "cms_modules", ["id"]);
    t.check("cms_pages_status_check", "status in ('active','inactive')");
  }),
  schema.create("cms_seo_modules", t => {
    t.string("module_id", 36).primary().ascii();
    t.integer("include_in_sitemap");
    t.text("content_json").nullable();
    t.integer("product_snippet_check").default(1);
    t.foreign(["module_id"], "cms_seo_modules_module_fk", "cms_modules", ["id"], "cascade");
    t.check("cms_seo_modules_sitemap_check", "include_in_sitemap in (0, 1)");
  }),
  schema.create("cms_seo_pages", t => {
    t.string("page_id", 36).ascii().primary();
    t.integer("include_in_sitemap");
    t.integer("noindex").default(0);
    t.text("content_json").nullable();
    t.foreign(["page_id"], "cms_seo_pages_page_fk", "cms_pages", ["id"], "cascade");
    t.check("cms_seo_pages_sitemap_check", "include_in_sitemap in (0, 1)");
    t.check("cms_seo_pages_noindex_check", "noindex in (0, 1)");
  }),
  schema.create("cms_seo_locales", t => {
    t.string("page_id", 36).ascii();
    t.string("locale", 35).ascii();
    t.string("title", 512).nullable();
    t.string("description", 2000).nullable();
    t.string("keywords", 500).nullable();
    t.text("image_json").nullable();
    t.integer("noindex").default(0);
    t.primary("page_id", "locale");
    t.index(["locale"], "cms_seo_locales_locale_idx");
    t.foreign(["page_id"], "cms_seo_locales_page_fk", "cms_pages", ["id"], "cascade");
    t.check("cms_seo_locales_locale_check", "length(locale) between 1 and 35");
    t.check("cms_seo_locales_title_check", "title is null or length(title) between 1 and 512");
    t.check("cms_seo_locales_description_check", "description is null or length(description) between 1 and 2000");
    t.check("cms_seo_locales_keywords_check", "keywords is null or length(keywords) between 1 and 500");
    t.check("cms_seo_locales_noindex_check", "noindex in (0, 1)");
  }),
  schema.create("cms_page_locales", t => {
    t.string("page_id", 36).ascii();
    t.string("locale", 35).ascii();
    t.text("content_json");
    t.integer("revision").default(1);
    t.primary("page_id", "locale");
    t.index(["locale"], "cms_page_locales_locale_idx");
    t.foreign(["page_id"], "cms_page_locales_page_fk", "cms_pages", ["id"], "cascade");
    t.check("cms_page_locales_locale_check", "length(locale) between 1 and 35");
    t.check("cms_page_locales_revision_check", "revision >= 1");
  }),
  schema.create("cms_seo_locale_work", t => {
    t.string("page_id", 36).ascii();
    t.string("locale", 35).ascii();
    t.string("attempt_id", 36).ascii();
    t.string("state", 16).ascii();
    t.integer("attempt_count");
    t.string("next_attempt_at", 32).ascii();
    t.text("lease_until").nullable();
    t.string("last_error", 1000).nullable();
    t.text("updated_at");
    t.primary("page_id", "locale");
    t.index(["next_attempt_at","page_id","locale"], "cms_seo_locale_work_next_attempt_at_idx");
    t.index(["locale","state"], "cms_seo_locale_work_locale_idx");
    t.foreign(["page_id"], "cms_seo_locale_work_page_fk", "cms_pages", ["id"], "cascade");
    t.check("cms_seo_locale_work_state_check", "state in ('queued', 'running', 'retry_wait', 'failed')");
    t.check("cms_seo_locale_work_attempt_check", "attempt_count >= 1");
    t.check("cms_seo_locale_work_locale_check", "length(locale) between 1 and 35");
  }),
  schema.create("cms_seo_locale_removals", t => {
    t.string("locale", 35).ascii().primary();
    t.text("removed_at");
    t.check("cms_seo_locale_removals_locale_check", "length(locale) between 1 and 35");
  }),
  schema.create("cms_asset_sources", t => {
    t.string("id", 36).ascii().primary();
    t.string("key", 64).ascii();
    t.string("label", 128);
    t.string("provider_key", 64).ascii();
    t.string("resource_driver_key", 64).ascii();
    t.string("directory_driver_key", 64).ascii();
    t.string("connection_key", 128).nullable().ascii();
    t.text("config_json");
    t.integer("sort_order").default(0);
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["key"], "cms_asset_sources_key_idx");
    t.index(["status","sort_order","key"], "cms_asset_sources_status_order_idx");
    t.check("cms_asset_sources_status_check", "status in ('active','inactive')");
  }),
  schema.create("cms_asset_directories", t => {
    t.string("id", 36).ascii().primary();
    t.string("source_id", 36).ascii();
    t.string("parent_id", 36).nullable().ascii();
    t.string("name", 255);
    t.string("parent_key", 36).ascii();
    t.string("name_normalized", 255);
    t.integer("sort_order").default(0);
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["parent_id"], "cms_asset_directories_parent_id_idx");
    t.index(["source_id","parent_id","sort_order"], "cms_asset_directories_source_parent_idx");
    t.index(["source_id","sort_order","name"], "cms_asset_directories_source_order_idx");
    t.unique(["source_id","parent_key","name_normalized"], "cms_asset_directories_source_parent_name_idx");
    t.foreign(["source_id"], "cms_asset_directories_source_fk", "cms_asset_sources", ["id"]);
    t.foreign(["parent_id"], "cms_asset_directories_parent_fk", "cms_asset_directories", ["id"]);
  }),
  schema.create("cms_asset_resource_extensions", t => {
    t.string("id", 36).ascii().primary();
    t.string("source_id", 36).ascii();
    t.text("resource_id");
    t.text("title").nullable();
    t.text("alt").nullable();
    t.string("remark", 500).nullable();
    t.string("asset_type", 16).ascii();
    t.string("content_type", 255).nullable().ascii();
    t.integer("width").nullable();
    t.integer("height").nullable();
    t.integer("duration_seconds").nullable();
    t.string("published_at", 64).nullable();
    t.string("poster_extension_id", 36).nullable().ascii();
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["source_id","status","asset_type"], "cms_asset_resource_extensions_source_idx");
    t.index(["source_id","created_at","id"], "cms_asset_resource_extensions_source_created_idx");
    t.index(["poster_extension_id"], "cms_asset_resource_extensions_poster_idx");
    t.foreign(["source_id"], "cms_asset_resource_extensions_source_fk", "cms_asset_sources", ["id"]);
    t.foreign(["poster_extension_id"], "cms_asset_resource_extensions_poster_fk", "cms_asset_resource_extensions", ["id"]);
    t.check("cms_asset_resource_extensions_status_check", "status in ('active','inactive')");
  }),
  schema.create("cms_asset_directory_resources", t => {
    t.string("id", 36).ascii().primary();
    t.string("source_id", 36).ascii();
    t.string("directory_id", 36).ascii();
    t.string("extension_id", 36).ascii();
    t.integer("sort_order").default(0);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["directory_id","extension_id"], "cms_asset_directory_resources_membership_idx");
    t.index(["extension_id"], "cms_asset_directory_resources_extension_idx");
    t.index(["source_id","directory_id","sort_order"], "cms_asset_directory_resources_source_directory_idx");
    t.foreign(["source_id"], "cms_asset_directory_resources_source_fk", "cms_asset_sources", ["id"]);
    t.foreign(["directory_id"], "cms_asset_directory_resources_directory_fk", "cms_asset_directories", ["id"]);
    t.foreign(["extension_id"], "cms_asset_directory_resources_extension_fk", "cms_asset_resource_extensions", ["id"]);
  }),
  schema.create("cms_themes", t => {
    t.string("id", 36).ascii().primary();
    t.string("name", 128);
    t.text("content_json").default("{}");
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
  }),
  schema.create("cms_theme_templates", t => {
    t.string("id", 36).ascii().primary();
    t.string("theme_id", 36).ascii();
    t.string("key", 128).ascii();
    t.string("name", 128);
    t.text("content_json").default("{}");
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["theme_id","key"], "cms_theme_templates_theme_key_idx");
    t.foreign(["theme_id"], "cms_theme_templates_theme_fk", "cms_themes", ["id"]);
  }),
  schema.create("cms_list_publications", t => {
    t.string("module_id", 36).ascii();
    t.string("scope_key", 42).ascii();
    t.string("generation", 36).ascii();
    t.integer("pending");
    t.primary("module_id", "scope_key");
    t.index(["pending","module_id"], "cms_list_publications_pending_idx");
    t.foreign(["module_id"], "cms_list_publications_module_fk", "cms_modules", ["id"], "cascade");
  }),
  schema.create("cms_category_list_orders", t => {
    t.string("module_id", 36).ascii();
    t.string("list_key", 64).ascii();
    t.string("category_entry_id", 36).ascii();
    t.string("entry_id", 36).ascii();
    t.integer("sort_order");
    t.primary("module_id", "list_key", "category_entry_id", "entry_id");
    t.index(["module_id","sort_order"], "cms_category_list_orders_top_idx");
    t.index(["entry_id"], "cms_category_list_orders_entry_idx");
    t.index(["category_entry_id"], "cms_category_list_orders_category_idx");
    t.foreign(["module_id"], "cms_category_list_orders_module_fk", "cms_modules", ["id"], "cascade");
  }),
  schema.create("survey_collection_definitions", t => {
    t.string("id", 36).ascii().primary();
    t.string("key", 64).ascii();
    t.string("remark", 160);
    t.string("status", 16).ascii();
    t.string("identity_policy", 16).ascii();
    t.string("duplicate_policy", 16).ascii();
    t.string("notify_email", 254).nullable();
    t.text("structure_json");
    t.text("copy_json");
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["key"], "survey_collection_definitions_key_idx");
    t.index(["status"], "survey_collection_definitions_status_idx");
    t.check("survey_collection_definitions_status_check", "status in ('draft','published','closed')");
    t.check("survey_collection_definitions_identity_check", "identity_policy in ('member','guest','any','anonymous')");
    t.check("survey_collection_definitions_duplicate_check", "duplicate_policy in ('unlimited','member','guest','context')");
  }),
  schema.create("survey_definitions", t => {
    t.string("id", 36).ascii().primary();
    t.string("key", 64).ascii();
    t.string("remark", 160);
    t.string("status", 16).ascii();
    t.string("identity_policy", 16).ascii();
    t.string("duplicate_policy", 16).ascii();
    t.string("notify_email", 254).nullable();
    t.text("structure_json");
    t.text("copy_json");
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["key"], "survey_definitions_key_idx");
    t.index(["status"], "survey_definitions_status_idx");
    t.check("survey_definitions_status_check", "status in ('draft','published','closed')");
    t.check("survey_definitions_identity_check", "identity_policy in ('member','guest','any','anonymous')");
    t.check("survey_definitions_duplicate_check", "duplicate_policy in ('visitor','member','guest','context')");
  }),
  schema.create("survey_sessions", t => {
    t.string("id", 36).ascii().primary();
    t.string("survey_kind", 16).ascii();
    t.string("survey_id", 36).ascii();
    t.string("status", 16).ascii();
    t.string("respondent_kind", 16).ascii();
    t.string("member_account_id", 36).nullable();
    t.string("guest_account_id", 36).nullable();
    t.string("visitor_hash", 128).nullable().ascii();
    t.string("dedupe_key", 160).nullable();
    t.string("client_token", 36).ascii();
    t.string("public_code", 16).ascii();
    t.string("mark", 16).ascii().default("pending");
    t.string("remark", 2000).nullable();
    t.string("locale", 35).ascii();
    t.string("page_path", 686);
    t.string("block_id", 64).nullable();
    t.string("entry_id", 36).nullable().ascii();
    t.string("submitted_at", 64);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["survey_id","client_token"], "survey_sessions_survey_token_idx");
    t.unique(["public_code"], "survey_sessions_public_code_idx");
    t.unique(["survey_id","dedupe_key"], "survey_sessions_survey_dedupe_idx", "dedupe_key is not null");
    t.index(["survey_id","submitted_at"], "survey_sessions_survey_submitted_idx");
    t.index(["submitted_at"], "survey_sessions_submitted_idx");
    t.index(["mark","submitted_at"], "survey_sessions_mark_submitted_idx");
    t.index(["member_account_id"], "survey_sessions_member_idx");
    t.index(["guest_account_id"], "survey_sessions_guest_idx");
    t.index(["survey_kind","survey_id"], "survey_sessions_kind_idx");
    t.foreign(["member_account_id"], "survey_sessions_member_fk", "member_accounts", ["id"], "restrict");
    t.foreign(["guest_account_id"], "survey_sessions_guest_fk", "guest_accounts", ["id"], "restrict");
    t.check("survey_sessions_kind_check", "survey_kind in ('collection','survey')");
    t.check("survey_sessions_status_check", "status = 'submitted'");
    t.check("survey_sessions_mark_check", "mark in ('pending','useful','spam')");
    t.check("survey_sessions_respondent_check", "respondent_kind in ('member','guest','anonymous')");
    t.check("survey_sessions_identity_check", "(respondent_kind = 'member' and member_account_id is not null and guest_account_id is null) or (respondent_kind = 'guest' and guest_account_id is not null and member_account_id is null) or (respondent_kind = 'anonymous' and member_account_id is null and guest_account_id is null)");
  }),
  schema.create("survey_answers", t => {
    t.string("id", 36).ascii().primary();
    t.string("session_id", 36).ascii();
    t.string("question_key", 64).ascii();
    t.string("question_type", 16).ascii();
    t.integer("shown").default(1);
    t.text("value_text").nullable();
    t.real("value_number").nullable();
    t.string("value_option", 64).nullable().ascii();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["session_id","question_key"], "survey_answers_session_question_idx");
    t.index(["session_id"], "survey_answers_session_idx");
    t.foreign(["session_id"], "survey_answers_session_fk", "survey_sessions", ["id"], "cascade");
    t.check("survey_answers_shown_check", "shown in (0,1)");
    t.check("survey_answers_type_check", "question_type in ('text','textarea','email','phone','password','date','datetime','blank','hidden','number','nps','slider','select','radio','switch','image_choice','checkbox','rank','file')");
    t.check("survey_answers_value_check", "(question_type in ('text','textarea','email','phone','password','date','datetime','blank','hidden','rank') and value_number is null and value_option is null) or (question_type in ('number','nps','slider') and value_text is null and value_option is null) or (question_type in ('select','radio','switch','image_choice') and value_text is null and value_number is null) or (question_type = 'checkbox' and value_text is null and value_number is null) or (question_type = 'file' and value_text is null and value_number is null and value_option is null)");
  }),
  schema.create("survey_answer_options", t => {
    t.string("id", 36).ascii().primary();
    t.string("answer_id", 36).ascii();
    t.string("option_key", 64).ascii();
    t.integer("sort_order");
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["answer_id","option_key"], "survey_answer_options_answer_option_idx");
    t.foreign(["answer_id"], "survey_answer_options_answer_fk", "survey_answers", ["id"], "cascade");
    t.check("survey_answer_options_sort_order_check", "sort_order >= 0");
  }),
  schema.create("survey_answer_files", t => {
    t.string("id", 36).ascii().primary();
    t.string("answer_id", 36).ascii();
    t.string("object_key", 512);
    t.string("content_type", 255).ascii();
    t.integer("byte_size");
    t.string("logical_path", 255);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.index(["answer_id"], "survey_answer_files_answer_idx");
    t.foreign(["answer_id"], "survey_answer_files_answer_fk", "survey_answers", ["id"], "cascade");
    t.check("survey_answer_files_size_check", "byte_size >= 0");
  }),
  schema.create("survey_deliveries", t => {
    t.string("id", 36).ascii().primary();
    t.string("session_id", 36).ascii();
    t.string("channel", 32).ascii();
    t.string("status", 16).ascii();
    t.integer("attempt_count").default(0);
    t.string("email_receipt_id", 36).nullable().ascii();
    t.string("last_error", 500).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["session_id","channel"], "survey_deliveries_session_channel_idx");
    t.index(["status"], "survey_deliveries_status_idx");
    t.foreign(["session_id"], "survey_deliveries_session_fk", "survey_sessions", ["id"], "cascade");
    t.check("survey_deliveries_channel_check", "channel in ('submitter_email','admin_email','admin_inbox')");
    t.check("survey_deliveries_status_check", "status in ('pending','sent','failed')");
  }),
  schema.create("survey_publication_pending", t => {
    t.string("survey_id", 36).primary().ascii();
    t.string("revision", 36).ascii();
    t.string("updated_at", 64).ascii();
    t.string("claim_id", 36).nullable().ascii();
    t.string("claimed_until", 64).nullable().ascii();
    t.index(["updated_at","survey_id"], "survey_publication_pending_order_idx");
  }),
  schema.create("analytics_search_days", t => {
    t.string("scope_id", 36).ascii();
    t.string("day", 10).ascii();
    t.string("keyword", 100).binary();
    t.integer("clicks");
    t.integer("impressions");
    t.real("position");
    t.primary("scope_id", "day", "keyword");
  }),
  schema.create("analytics_serp_samples", t => {
    t.string("id", 64).primary().ascii();
    t.string("day", 10);
    t.string("engine", 10);
    t.string("channel_id", 64).nullable();
    t.string("keyword", 100).binary();
    t.string("provider", 20);
    t.string("domain", 253);
    t.string("country", 2);
    t.string("language", 8);
    t.integer("revision");
    t.text("status");
    t.string("job_id", 255);
    t.integer("position").nullable();
    t.text("url").nullable();
    t.integer("result_count").nullable();
    t.text("checked_at").nullable();
    t.text("snapshot_key").nullable();
    t.text("error").nullable();
    t.index(["channel_id","engine"], "analytics_serp_samples_channel_idx");
    t.index(["day","engine"], "analytics_serp_samples_day_idx");
  }),
  schema.create("analytics_settings", t => {
    t.string("id", 16).ascii().primary();
    t.string("consent", 16).ascii();
    t.string("timezone", 64).ascii().default("UTC");
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.check("analytics_settings_consent_check", "consent in ('required','exempt')");
    t.check("analytics_settings_id_check", "id = 'default'");
  }),
  schema.create("analytics_rollups", t => {
    t.string("id", 36).ascii().primary();
    t.string("grain", 8).ascii();
    t.string("period_start", 10).ascii();
    t.string("timezone", 64).ascii();
    t.string("dimension_type", 16).ascii();
    t.string("dimension_key", 500);
    t.integer("pageviews").default(0);
    t.integer("sessions").default(0);
    t.integer("engaged_sessions").default(0);
    t.integer("new_visitors").default(0);
    t.integer("engagement_ms").default(0);
    t.integer("unique_users").default(0);
    t.integer("users_available").default(0);
    t.integer("sampled").default(0);
    t.integer("final").default(0);
    t.integer("totals_applied").default(0);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["grain","period_start","timezone","dimension_type","dimension_key"], "analytics_rollups_identity_idx");
    t.index(["grain","period_start"], "analytics_rollups_period_idx");
    t.index(["dimension_type"], "analytics_rollups_dimension_idx");
    t.check("analytics_rollups_grain_check", "grain in ('day','month','total')");
    t.check("analytics_rollups_dimension_check", "dimension_type in ('site','page','entry','channel','country','device','browser','domain','locale','source','referrer','os','region','campaign','landing')");
    t.check("analytics_rollups_flags_check", "users_available in (0,1) and sampled in (0,1) and final in (0,1) and totals_applied in (0,1)");
  }),
  schema.create("chat_library", t => {
    t.string("id", 36).ascii().primary();
    t.string("remark", 500).default("");
    t.string("prompt", 4000).default("");
    t.string("keywords", 800);
    t.string("kind", 16).ascii();
    t.string("message_type", 16).ascii();
    t.text("content_json");
    t.string("created_at", 64).ascii();
    t.string("updated_at", 64).ascii();
    t.index(["updated_at"], "chat_library_updated_idx");
    t.index(["kind","updated_at"], "chat_library_kind_updated_idx");
    t.check("chat_library_remark_check", "length(remark) <= 500");
    t.check("chat_library_prompt_check", "length(prompt) <= 4000");
    t.check("chat_library_keywords_check", "length(keywords) between 3 and 800");
    t.check("chat_library_kind_check", "kind in ('knowledge','message')");
    t.check("chat_library_type_check", "(kind = 'message' and message_type in ('text','image','file','link','rich','social','choice','form')) or (kind = 'knowledge' and message_type = 'corpus')");
    t.check("chat_library_content_check", "length(content_json) between 2 and 16383");
  }),
  schema.create("chat_conversations", t => {
    t.string("id", 36).ascii().primary();
    t.string("token_hash", 64).ascii();
    t.string("locale", 35).ascii();
    t.string("page_path", 500);
    t.string("module_id", 36).nullable().ascii();
    t.string("entry_id", 36).nullable().ascii();
    t.string("page_id", 36).nullable().ascii();
    t.string("mark", 16).ascii().default("pending");
    t.string("created_at", 64).ascii();
    t.string("updated_at", 64).ascii();
    t.unique(["token_hash"], "chat_conversations_token_idx");
    t.index(["updated_at"], "chat_conversations_updated_idx");
    t.index(["mark","updated_at"], "chat_conversations_mark_updated_idx");
    t.index(["created_at","mark"], "chat_conversations_created_idx");
    t.check("chat_conversations_locale_check", "length(locale) between 2 and 35");
    t.check("chat_conversations_path_check", "length(page_path) between 1 and 500");
    t.check("chat_conversations_module_check", "module_id is null or length(module_id) = 36");
    t.check("chat_conversations_entry_check", "entry_id is null or length(entry_id) = 36");
    t.check("chat_conversations_page_check", "page_id is null or length(page_id) = 36");
    t.check("chat_conversations_mark_check", "mark in ('pending','useful','spam')");
  }),
  schema.create("chat_messages", t => {
    t.string("id", 36).ascii().primary();
    t.string("conversation_id", 36).ascii();
    t.string("turn_id", 36).ascii();
    t.integer("seq");
    t.string("role", 16).ascii();
    t.string("kind", 16).ascii();
    t.string("content", 8000);
    t.text("card_json").default("");
    t.string("created_at", 64).ascii();
    t.unique(["conversation_id","seq"], "chat_messages_order_idx");
    t.index(["conversation_id","turn_id"], "chat_messages_turn_idx");
    t.index(["role","created_at"], "chat_messages_role_created_idx");
    t.foreign(["conversation_id"], "chat_messages_conversation_fk", "chat_conversations", ["id"]);
    t.check("chat_messages_role_check", "role in ('user','assistant')");
    t.check("chat_messages_kind_check", "kind in ('text','card')");
    t.check("chat_messages_seq_check", "seq >= 1");
    t.check("chat_messages_content_check", "length(content) between 1 and 8000");
    t.check("chat_messages_card_check", "(kind = 'text' and card_json = '') or (kind = 'card' and length(card_json) between 2 and 16383)");
  }),
  schema.create("chat_submissions", t => {
    t.string("id", 36).ascii().primary();
    t.string("conversation_id", 36).ascii();
    t.string("record_id", 36).ascii();
    t.string("message_id", 36).ascii();
    t.string("kind", 16).ascii();
    t.text("payload_json");
    t.string("mark", 16).ascii().default("pending");
    t.string("created_at", 64).ascii();
    t.index(["message_id"], "chat_submissions_message_idx");
    t.unique(["record_id","message_id"], "chat_submissions_record_message_idx");
    t.index(["conversation_id","created_at"], "chat_submissions_visitor_idx");
    t.index(["created_at"], "chat_submissions_created_idx");
    t.index(["mark","created_at"], "chat_submissions_mark_created_idx");
    t.foreign(["conversation_id"], "chat_submissions_conversation_fk", "chat_conversations", ["id"]);
    t.check("chat_submissions_record_check", "length(record_id) = 36");
    t.check("chat_submissions_message_check", "length(message_id) = 36");
    t.check("chat_submissions_kind_check", "kind in ('choice','form')");
    t.check("chat_submissions_payload_check", "length(payload_json) between 2 and 16383");
    t.check("chat_submissions_mark_check", "mark in ('pending','useful','spam')");
  }),
  schema.create("chat_rollups", t => {
    t.string("id", 36).ascii().primary();
    t.string("grain", 8).ascii();
    t.string("period_start", 10).ascii();
    t.string("timezone", 64).ascii();
    t.string("dimension_type", 16).ascii();
    t.string("dimension_key", 500);
    t.integer("opens").default(0);
    t.integer("conversations").default(0);
    t.integer("questions").default(0);
    t.integer("cards").default(0);
    t.integer("submissions").default(0);
    t.integer("searches").default(0);
    t.integer("empty_searches").default(0);
    t.integer("failures").default(0);
    t.integer("sampled").default(0);
    t.integer("final").default(0);
    t.string("created_at", 64).ascii();
    t.string("updated_at", 64).ascii();
    t.unique(["grain","period_start","timezone","dimension_type","dimension_key"], "chat_rollups_identity_idx");
    t.index(["final"], "chat_rollups_final_idx");
    t.check("chat_rollups_grain_check", "grain = 'day'");
    t.check("chat_rollups_dimension_check", "dimension_type in ('site','path','locale','card','submission','keyword')");
    t.check("chat_rollups_flags_check", "sampled in (0,1) and final in (0,1)");
  }),
  schema.create("comment_threads", t => {
    t.string("id", 36).ascii().primary();
    t.string("target_type", 64).ascii();
    t.string("target_id", 128);
    t.string("visibility", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["target_type","target_id"], "comment_threads_target_idx");
    t.index(["created_at","id"], "comment_threads_created_idx");
    t.check("comment_threads_visibility_check", "visibility in ('visible','hidden')");
  }),
  schema.create("comment_items", t => {
    t.string("id", 36).ascii().primary();
    t.string("thread_id", 36).ascii();
    t.string("parent_id", 36).nullable().ascii();
    t.string("author_kind", 16).ascii();
    t.string("author_id", 36).nullable().ascii();
    t.string("author_name", 80);
    t.text("body");
    t.string("state", 16).ascii();
    t.string("mark", 16).ascii().default("pending");
    t.integer("revision").default(1);
    t.string("request_id", 36).ascii();
    t.string("request_fingerprint", 64).ascii();
    t.string("edited_at", 64).nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["thread_id","id"], "comment_items_thread_id_idx");
    t.unique(["thread_id","request_id"], "comment_items_thread_request_idx");
    t.index(["thread_id","parent_id","created_at","id"], "comment_items_branch_idx");
    t.index(["thread_id","state","created_at"], "comment_items_thread_state_idx");
    t.index(["author_kind","author_id"], "comment_items_author_idx");
    t.index(["mark","created_at"], "comment_items_mark_created_idx");
    t.index(["created_at","id"], "comment_items_created_idx");
    t.foreign(["thread_id"], "comment_items_thread_fk", "comment_threads", ["id"]);
    t.foreign(["thread_id","parent_id"], "comment_items_parent_fk", "comment_items", ["thread_id","id"]);
    t.check("comment_items_author_kind_check", "author_kind in ('anonymous','guest','member','admin')");
    t.check("comment_items_author_id_check", "(author_kind in ('anonymous','admin') and author_id is null) or (author_kind in ('guest','member') and author_id is not null)");
    t.check("comment_items_state_check", "state in ('visible','hidden','deleted')");
    t.check("comment_items_mark_check", "mark in ('pending','useful','spam')");
  }),
  schema.create("storage_objects", t => {
    t.string("id", 36).primary();
    t.string("storage_key", 32).ascii();
    t.string("object_key", 760);
    t.text("content_type");
    t.integer("size");
    t.text("checksum_sha256").nullable();
    t.text("etag");
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.string("deleted_at", 64).nullable();
    t.unique(["storage_key","object_key"], "storage_objects_storage_object_key_idx", "deleted_at is null");
    t.index(["storage_key","object_key"], "storage_objects_storage_key_object_key_idx");
    t.index(["deleted_at"], "storage_objects_deleted_at_idx");
  }),
  schema.create("storage_entries", t => {
    t.string("id", 36).primary();
    t.string("storage_key", 32).ascii();
    t.text("entry_kind");
    t.string("object_key", 760).nullable();
    t.string("mount_key", 128).ascii();
    t.string("logical_path", 512);
    t.string("delivery_path", 512).nullable();
    t.string("visibility", 16).nullable();
    t.text("asset_type").nullable();
    t.text("asset_state").nullable();
    t.string("physical_delete_status", 16).default("active");
    t.text("physical_delete_error").nullable();
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.string("deleted_at", 64).nullable();
    t.unique(["storage_key","object_key"], "storage_entries_storage_object_key_idx", "deleted_at is null and object_key is not null");
    t.unique(["storage_key","mount_key","logical_path"], "storage_entries_storage_mount_logical_path_idx", "deleted_at is null");
    t.unique(["storage_key","delivery_path"], "storage_entries_storage_delivery_path_idx", "deleted_at is null and delivery_path is not null");
    t.index(["storage_key","mount_key","logical_path"], "storage_entries_storage_mount_logical_path_order_idx");
    t.index(["storage_key","object_key"], "storage_entries_storage_key_object_key_idx");
    t.index(["storage_key","delivery_path"], "storage_entries_storage_key_delivery_path_idx");
    t.index(["storage_key","visibility","delivery_path"], "storage_entries_storage_visibility_delivery_path_idx");
    t.index(["deleted_at"], "storage_entries_deleted_at_idx");
    t.index(["physical_delete_status","updated_at","id"], "storage_entries_physical_delete_idx");
    t.check("storage_entries_physical_delete_status_check", "physical_delete_status in ('active','pending','deleted','failed')");
  }),
  schema.create("storage_upload_sessions", t => {
    t.string("id", 36).primary();
    t.string("ticket_id", 36).nullable();
    t.string("storage_key", 32).ascii();
    t.string("object_key", 760);
    t.string("mount_key", 128).ascii();
    t.string("logical_path", 512);
    t.string("delivery_path", 512);
    t.text("asset_type");
    t.text("content_type");
    t.text("transport");
    t.text("upload_mode");
    t.integer("size_bytes").nullable();
    t.text("checksum_sha256").nullable();
    t.integer("part_size").nullable();
    t.text("multipart_upload_id").nullable();
    t.string("visibility", 16);
    t.string("status", 32);
    t.text("session_key_hash");
    t.string("expires_at", 64);
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["ticket_id"], "storage_upload_sessions_ticket_id_idx", "ticket_id is not null");
    t.unique(["storage_key","object_key"], "storage_upload_sessions_storage_object_key_active_idx", "status in ('pending', 'cleanup_pending')");
    t.unique(["storage_key","mount_key","logical_path"], "storage_upload_sessions_storage_mount_logical_path_active_idx", "status in ('pending', 'cleanup_pending')");
    t.unique(["storage_key","delivery_path"], "storage_upload_sessions_storage_delivery_path_active_idx", "status in ('pending', 'cleanup_pending')");
    t.index(["storage_key","mount_key","logical_path"], "storage_upload_sessions_storage_mount_logical_path_idx");
    t.index(["storage_key","delivery_path"], "storage_upload_sessions_storage_key_delivery_path_idx");
    t.index(["storage_key","status","expires_at"], "storage_upload_sessions_storage_status_expires_at_idx");
    t.index(["status","expires_at","id"], "storage_upload_sessions_status_expires_at_idx");
    t.index(["created_at","id"], "storage_upload_sessions_created_idx");
    t.index(["status","created_at","id"], "storage_upload_sessions_status_created_idx");
    t.index(["storage_key","created_at","id"], "storage_upload_sessions_storage_created_idx");
  }),
  schema.create("storage_upload_parts", t => {
    t.string("session_id", 36);
    t.integer("part_number");
    t.text("etag");
    t.integer("size");
    t.string("created_at", 64);
    t.string("updated_at", 64);
    t.unique(["session_id","part_number"], "storage_upload_parts_session_part_idx");
    t.index(["session_id"], "storage_upload_parts_session_idx");
  }),
  schema.create("ai_agent_usage", t => {
    t.string("agent_key", 512).ascii().primary();
    t.integer("calls").default(0);
    t.integer("input_tokens").default(0);
    t.integer("output_tokens").default(0);
    t.integer("total_tokens").default(0);
    t.string("created_at", 64).ascii();
    t.string("updated_at", 64).ascii();
    t.check("ai_agent_usage_counts_check", "calls >= 0 and input_tokens >= 0 and output_tokens >= 0 and total_tokens >= 0");
  }),
  schema.create("email_send_usage", t => {
    t.string("purpose_key", 64).ascii().primary();
    t.integer("sends").default(0);
    t.string("created_at", 64).ascii();
    t.string("updated_at", 64).ascii();
    t.check("email_send_usage_sends_check", "sends >= 0");
  }),
  schema.create("payment_checkout", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("subject_kind", 255).ascii();
    t.string("subject_id", 255).ascii();
    t.string("reference_kind", 255).ascii();
    t.string("reference_id", 255).ascii();
    t.text("purchase_snapshot");
    t.bigint("amount");
    t.string("currency", 255).ascii();
    t.string("status", 255).ascii();
    t.string("provider_checkout_id", 255).nullable().ascii();
    t.text("url").nullable();
    t.text("client_action").nullable();
    t.text("return_url").nullable();
    t.text("cancel_url").nullable();
    t.text("reconcile_error").nullable();
    t.bigint("version");
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["driver","account","mode","provider_checkout_id"], "payment_checkout_provider_idx");
    t.index(["subject_kind","subject_id","reference_kind","reference_id","created_at","id"], "payment_checkout_subject_idx");
    t.index(["driver","status","updated_at","id"], "payment_checkout_reconcile_idx");
    t.index(["created_at","id"], "payment_checkout_created_idx");
    t.check("payment_checkout_amount_check", "amount > 0 and amount <= 9007199254740991 and version > 0 and version <= 9007199254740991");
  }),
  schema.create("payment_charge", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("checkout_id", 255).ascii();
    t.string("provider_charge_id", 255).ascii();
    t.bigint("amount");
    t.string("currency", 255).ascii();
    t.bigint("refunded_amount");
    t.bigint("refund_reserved").default(0);
    t.string("refund_reservation_token", 255).nullable().ascii();
    t.string("status", 255).ascii();
    t.bigint("version");
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["driver","account","mode","provider_charge_id"], "payment_charge_provider_idx");
    t.index(["checkout_id","status","created_at","id"], "payment_charge_checkout_idx");
    t.index(["created_at","id"], "payment_charge_created_idx");
    t.foreign(["checkout_id"], "payment_charge_checkout_fk", "payment_checkout", ["id"], "restrict");
    t.check("payment_charge_amount_check", "amount > 0 and amount <= 9007199254740991 and refunded_amount >= 0 and refund_reserved >= 0 and refunded_amount + refund_reserved <= amount and version > 0 and version <= 9007199254740991");
  }),
  schema.create("payment_refund", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("charge_id", 255).ascii();
    t.string("provider_refund_id", 255).nullable().ascii();
    t.bigint("amount");
    t.string("currency", 255).ascii();
    t.string("status", 255).ascii();
    t.bigint("version");
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["driver","account","mode","provider_refund_id"], "payment_refund_provider_idx");
    t.index(["driver","status","updated_at","id"], "payment_refund_reconcile_idx");
    t.index(["created_at","id"], "payment_refund_created_idx");
    t.foreign(["charge_id"], "payment_refund_charge_fk", "payment_charge", ["id"], "restrict");
    t.check("payment_refund_amount_check", "amount > 0 and amount <= 9007199254740991 and version > 0 and version <= 9007199254740991");
  }),
  schema.create("payment_subscription", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("checkout_id", 255).ascii();
    t.string("provider_subscription_id", 255).ascii();
    t.text("purchase_snapshot");
    t.string("status", 255).ascii();
    t.integer("cancel_at_period_end");
    t.string("trial_end", 255).nullable().ascii();
    t.string("current_period_end", 255).nullable().ascii();
    t.string("reconcile_cursor", 255).nullable().ascii();
    t.string("reconcile_failed_at", 255).nullable().ascii();
    t.string("reconcile_at", 255).nullable().ascii();
    t.text("reconcile_error").nullable();
    t.integer("reconcile_pass_error").default(0);
    t.bigint("version");
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["driver","account","mode","provider_subscription_id"], "payment_subscription_provider_idx");
    t.unique(["checkout_id"], "payment_subscription_checkout_idx");
    t.index(["driver","reconcile_at","id"], "payment_subscription_reconcile_idx");
    t.index(["created_at","id"], "payment_subscription_created_idx");
    t.foreign(["checkout_id"], "payment_subscription_checkout_fk", "payment_checkout", ["id"], "restrict");
    t.check("payment_subscription_version_check", "version > 0 and version <= 9007199254740991 and cancel_at_period_end in (0, 1)");
  }),
  schema.create("payment_operation", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("kind", 255).ascii();
    t.string("idempotency_key", 255).ascii();
    t.string("fingerprint", 255).ascii();
    t.string("provider_idempotency_key", 255).ascii();
    t.string("retry_until", 255).nullable().ascii();
    t.string("object_id", 255).ascii();
    t.string("status", 255).ascii();
    t.string("actor", 255).nullable().ascii();
    t.text("error").nullable();
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["kind","idempotency_key"], "payment_operation_identity_idx");
    t.index(["object_id","kind","status"], "payment_operation_object_idx");
    t.index(["status","updated_at","id"], "payment_operation_reconcile_idx");
    t.index(["created_at","id"], "payment_operation_created_idx");
  }),
  schema.create("payment_transition", t => {
    t.string("id", 255).ascii().primary();
    t.string("object_id", 255).ascii();
    t.bigint("version");
    t.string("event_key", 255).ascii();
    t.string("publication_job_id", 255).nullable().ascii();
    t.string("created_at", 255).ascii();
    t.unique(["object_id","version"], "payment_transition_identity_idx");
    t.index(["publication_job_id"], "payment_transition_publication_idx");
    t.check("payment_transition_version_check", "version > 0 and version <= 9007199254740991");
  }),
  schema.create("payment_webhook", t => {
    t.string("id", 255).ascii().primary();
    t.string("driver", 255).ascii();
    t.string("account", 255).ascii();
    t.string("mode", 255).ascii();
    t.string("provider_event_id", 255).ascii();
    t.string("event_type", 255).ascii();
    t.string("status", 255).ascii();
    t.text("payload");
    t.text("error").nullable();
    t.string("created_at", 255).ascii();
    t.string("updated_at", 255).ascii();
    t.unique(["driver","account","mode","provider_event_id"], "payment_webhook_provider_idx");
    t.index(["status","updated_at","id"], "payment_webhook_reconcile_idx");
    t.index(["created_at","id"], "payment_webhook_created_idx");
  }),
];
