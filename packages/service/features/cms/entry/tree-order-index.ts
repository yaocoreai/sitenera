import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { SchemaCommand } from "@platform/database/schema.ts";
import { moduleKeyPattern } from "../contract/manifest-rules.ts";

export type TreeEntryOrderDirection = "asc" | "desc";

export function treeEntryOrderIndex(moduleKey: string, createdAt: TreeEntryOrderDirection = "asc", scope: "all" | "status" = "all") {
  if (!moduleKeyPattern.test(moduleKey)) throw new Error(`Invalid CMS module key: ${moduleKey}`);
  const table = `cms_entry_${moduleKey}`;
  const name = `${table}_tree${scope === "status" ? "_status" : ""}_order${createdAt === "desc" ? "_desc" : ""}`;
  const index = name.length <= 63 ? name : `${name.slice(0, 46)}_${bytesToHex(sha256(new TextEncoder().encode(name))).slice(0, 16)}`;
  const direction = createdAt === "desc" ? "DESC" : "ASC";
  const scopeColumns = scope === "status" ? "parent_entry_id, status" : "parent_entry_id";
  return new SchemaCommand(
    `CREATE INDEX IF NOT EXISTS "${index}" ON "${table}" (${scopeColumns}, sort_order DESC, created_at ${direction}, id ${direction});`,
  );
}

export function treeEntryOrderIndexes(moduleKey: string, createdAt: TreeEntryOrderDirection) {
  return [treeEntryOrderIndex(moduleKey, createdAt), treeEntryOrderIndex(moduleKey, createdAt, "status")];
}
