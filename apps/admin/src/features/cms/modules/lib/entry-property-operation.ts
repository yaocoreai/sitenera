import type { OperationResult } from "@admin/common/agent/operations";

export function trackEntryPropertySave(
  entry: { id: string; revision: number },
  report: (result: OperationResult) => void,
) {
  let state: "waiting" | "started" | "partial" | "saved" = "waiting";
  const data = { entryId: entry.id, entryRevisionAtCreation: entry.revision, entry: "saved" };
  report({ outcome: "accepted", data: { ...data, properties: "pending" } });
  return {
    start() {
      if (state !== "waiting") return false;
      state = "started";
      return true;
    },
    complete(result: OperationResult) {
      if (state === "saved") return;
      state = result.outcome === "saved" || result.outcome === "no_changes" ? "saved" : "partial";
      report({
        outcome: state,
        issues: result.issues?.map((issue) => ({ tab: "properties", ...issue })),
        data: { ...data, properties: result.outcome, ...(result.data ? { propertyResult: result.data } : {}) },
      });
    },
    leaveEditor() {
      if (state !== "waiting") return;
      state = "partial";
      report({
        outcome: "partial",
        issues: [{ tab: "properties", message: "The entry was created. Its property draft was not submitted before the editor closed." }],
        data: { ...data, properties: "not_submitted" },
      });
    },
  };
}
