import { useMemo } from "react";
import { z } from "zod";
import type { AssistantJsonObject } from "@admin/api/modules/ai";
import { useComponentAgent } from "./components.ts";
import { definePageAction, type PageActionResult, type PageAgent } from "./runtime.ts";

type Attempt = Readonly<{
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}>;
type Detail = Readonly<{
  recordType: string;
  recordId: string;
  status: "loading" | "error" | "ready" | "stale";
  refreshing: boolean;
  record?: AssistantJsonObject;
  attempts?: readonly Attempt[];
}>;

export function recordListDetailsAgent(recordType: string, rows: readonly { id: string }[], open: (id: string) => void): PageAgent {
  return {
    context: { recordType, surface: "list" },
    actions: {
      openDetails: definePageAction({
        interfaceOnly: true,
        description: "Open the existing details panel for a record ID visible in the current table. Read the new panel tool scope after opening.",
        input: z.strictObject({ recordId: z.string().min(1).max(256) }),
        run: ({ recordId }) => {
          if (!rows.some(({ id }) => id === recordId)) return { status: "unavailable" };
          open(recordId);
          return { status: "ok", output: { requestedRecordId: recordId } };
        },
      }),
    },
  };
}

export function useRecordListDetails(recordType: string, rows: readonly { id: string }[], open: (id: string) => void) {
  useComponentAgent("detail", () => recordListDetailsAgent(recordType, rows, open), rows.length > 0);
}

export function recordDetailsAgent({ recordType, recordId, status, refreshing, record, attempts }: Detail, revision: string): PageAgent {
  const context = { recordType, surface: "panel", recordId, status, refreshing };
  const readable = status === "ready" || status === "stale";
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: definePageAction({
      readOnly: true,
      description: "Read the open record's load state, execution status, timing, and recorded attempt count. A stale result is from the last successful query after a refresh failed. Raw payloads and error messages are excluded.",
      input: z.strictObject({}),
      run: () => ({ status: "ok", output: {
        ...context,
        revision,
        record: readable ? record ?? null : null,
        recordedAttempts: readable ? attempts?.length ?? null : null,
      } }),
    }),
  };
  if (attempts && readable) actions.readAttempts = definePageAction({
    readOnly: true,
    description: "Read recorded attempts for this open record. Use the revision from inspect and continue with nextOffset. Error flags indicate a recorded message.",
    input: z.strictObject({ revision: z.uuid(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(20) }),
    run: ({ revision: expected, offset, limit }): PageActionResult => {
      if (expected !== revision) return { status: "unavailable", output: { reason: "record_changed" } };
      const rows = attempts.slice(offset, offset + limit).map(({ id, status, startedAt, finishedAt, errorMessage }) =>
        ({ id, status, startedAt, finishedAt, hasError: Boolean(errorMessage) }));
      const end = offset + rows.length;
      return { status: "ok", output: { recordId, revision, status, refreshing, rows, nextOffset: end < attempts.length ? end : null } };
    },
  });
  return { context, actions };
}

export function RecordDetailsAgent({ source, ...detail }: Detail & { source?: object }) {
  const revision = useMemo(() => crypto.randomUUID(), [detail.recordId, source]);
  useComponentAgent("detail", () => recordDetailsAgent(detail, revision));
  return null;
}
