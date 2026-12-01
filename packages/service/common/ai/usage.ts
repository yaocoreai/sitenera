import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { AIAgentUsage, AIUsage } from "./contracts.ts";

export type AIUsageStore = Readonly<{
  record(agent: string, usage: AIUsage, at: string): Promise<void>;
  list(): Promise<ReadonlyMap<string, AIAgentUsage>>;
}>;

type UsageRow = {
  agent_key: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
};

export function usageCounts(usage: AIUsage): Readonly<{
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}> {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens: usage.totalTokens ?? inputTokens + outputTokens,
  };
}

export function createAIUsageStore(open: () => Promise<Database>): AIUsageStore {
  return {
    async record(agent, usage, at) {
      const counts = usageCounts(usage);
      const database = await open();
      const db = orm(database);
      await db
        .table("ai_agent_usage")
        .insertValues(
          [
            "agent_key",
            "calls",
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "created_at",
            "updated_at",
          ],
          "(?, 1, ?, ?, ?, ?, ?)",
          agent,
          counts.inputTokens,
          counts.outputTokens,
          counts.totalTokens,
          at,
          at,
        )
        .onConflictRaw(
          "(agent_key) do update set\n           calls = ai_agent_usage.calls + 1,\n           input_tokens = ai_agent_usage.input_tokens + excluded.input_tokens,\n           output_tokens = ai_agent_usage.output_tokens + excluded.output_tokens,\n           total_tokens = ai_agent_usage.total_tokens + excluded.total_tokens,\n           updated_at = excluded.updated_at",
        )
        .run();
    },
    async list() {
      const database = await open();
      const db = orm(database);
      const listed = await db
        .table("ai_agent_usage")
        .select("agent_key", "calls", "input_tokens", "output_tokens", "total_tokens")
        .getResult<UsageRow>();
      const rows = new Map<string, AIAgentUsage>();
      for (const row of listed.results) {
        rows.set(row.agent_key, Object.freeze({
          calls: Number(row.calls),
          inputTokens: Number(row.input_tokens),
          outputTokens: Number(row.output_tokens),
          totalTokens: Number(row.total_tokens),
        }));
      }
      return rows;
    },
  };
}
