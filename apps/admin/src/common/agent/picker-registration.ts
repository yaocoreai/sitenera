import type { AssistantJsonObject } from "@admin/api/modules/ai";
import { operationFailure, type OperationIssue, type OperationResult } from "./operations";

type Resolution<T> = { value: T; registration: "existing" | "registered" | "already_registered" };
type DraftApplication = { applied: true } | { applied: false; issue: OperationIssue };

export async function settlePickerRegistration<T>(
  items: readonly T[],
  key: (item: T) => string,
  resolve: (item: T) => Promise<Resolution<T>>,
  apply: (items: T[]) => DraftApplication,
): Promise<OperationResult> {
  const settled = await Promise.allSettled(items.map(async (item) => resolve(item)));
  const failuresByIndex = settled.map((item) => item.status === "rejected" ? operationFailure(item.reason) : undefined);
  const resources = settled.map((item, index): AssistantJsonObject => item.status === "fulfilled"
    ? { id: key(items[index]!), resolvedId: key(item.value.value), outcome: "ready", registration: item.value.registration }
    : { id: key(items[index]!), ...failuresByIndex[index]! });
  const resolved = settled.flatMap((item) => item.status === "fulfilled" ? [item.value] : []);
  const registered = resolved.filter((item) => item.registration === "registered").length;
  const alreadyRegistered = resolved.filter((item) => item.registration === "already_registered").length;
  const failures = failuresByIndex.filter((item) => item !== undefined);
  const unconfirmed = failures.filter((item) => item.outcome === "outcome_unknown");
  let applied: boolean | null = false;
  let applyIssue: OperationResult["issues"];
  if (items.length && !failures.length) {
    try {
      const application = apply(resolved.map(({ value }) => value));
      applied = application.applied;
      if (!application.applied) applyIssue = [application.issue];
    } catch {
      applied = null;
      applyIssue = [{ code: "draft_apply_unverified", message: "The resources are ready. Reopen or inspect the parent to verify whether the draft was updated." }];
    }
  }
  const uncertain = applied === null || unconfirmed.length > 0;
  return {
    outcome: applied ? (registered ? "saved" : "no_changes") : registered ? "partial" : uncertain ? "outcome_unknown" : "rejected",
    issues: unconfirmed[0]?.issues ?? failures[0]?.issues ?? applyIssue,
    data: { applied, registered, alreadyRegistered, unconfirmedRegistrations: unconfirmed.length, resources, total: resources.length },
  };
}
