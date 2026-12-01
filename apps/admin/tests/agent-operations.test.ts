import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../src/api/http/error.ts";
import { createOperationJournal, operationFailure } from "../src/common/agent/operations.ts";

import { trackEntryPropertySave } from "../src/features/cms/modules/lib/entry-property-operation.ts";
import { emptySurveyValues, surveySaveIssues } from "../src/features/survey/lib/survey.ts";

const signal = new AbortController().signal;

test("an operation receipt follows a confirmed record through a later partial failure", async () => {
  const journal = createOperationJournal();
  const attempt = journal.start({ name: "createEntry", target: { moduleId: "m1" }, description: "Create", affects: "Basics and properties" });
  const accepted = { outcome: "accepted" as const, data: { entryId: "e1", properties: "pending" } };
  attempt.report(accepted);
  const operationId = attempt.output(accepted).operationId;
  const partial = { outcome: "partial" as const, data: { entryId: "e1", properties: "rejected" } };
  attempt.report(partial);
  assert.deepEqual(await journal.lookup.execute({ operationId }, signal), { status: "ok", output: attempt.output(partial) });
  assert.equal((await createOperationJournal().lookup.execute({ operationId }, signal)).status, "unavailable");
  assert.deepEqual(await journal.lookup.execute({ recent: true }, signal), { status: "ok", output: {
    operations: [{ operationId, action: "createEntry", target: { moduleId: "m1" }, outcome: "partial" }],
  } });
});

test("business errors expose only classified metadata and ambiguous writes stay unknown", () => {
  const error = new HttpError("private response", { status: 409, code: "revision_conflict", requestId: "trace", details: { password: "hidden" } });
  const result = operationFailure(error);
  assert.equal(result.outcome, "rejected");
  assert.deepEqual(result.data, { serviceCode: "revision_conflict", requestId: "trace" });
  assert.doesNotMatch(JSON.stringify(result), /private|password|hidden/);
  assert.equal(operationFailure(new HttpError("timeout", { status: 408 })).outcome, "outcome_unknown");
  assert.equal(operationFailure(new HttpError("timeout", { kind: "network" }), false).outcome, "rejected");
});

test("closing the entry editor distinguishes unsubmitted properties from writes already in progress", () => {
  const results: string[] = [];
  const entry = { id: "entry", revision: 3 };
  const waiting = trackEntryPropertySave(entry, (result) => results.push(`${result.outcome}:${result.data?.properties}`));
  waiting.leaveEditor();
  assert.equal(waiting.start(), false);
  assert.deepEqual(results.splice(0), ["accepted:pending", "partial:not_submitted"]);

  const writing = trackEntryPropertySave(entry, (result) => results.push(`${result.outcome}:${result.data?.properties}`));
  assert.equal(writing.start(), true);
  assert.equal(writing.start(), false);
  writing.leaveEditor();
  writing.complete({ outcome: "rejected" });
  assert.equal(writing.start(), false);
  writing.complete({ outcome: "saved", data: { revision: 4 } });
  writing.complete({ outcome: "rejected" });
  assert.deepEqual(results, ["accepted:pending", "partial:rejected", "saved:saved"]);
});

test("survey save blockers identify the owning tab across the whole draft", () => {
  const values = emptySurveyValues();
  values.submitterNotice = "on";
  values.submitterTemplate = "on";
  values.fields = [];
  assert.deepEqual(surveySaveIssues(values).map(({ tab, field }) => [tab, field]), [
    ["basic", "remark"], ["submitter", undefined], ["survey", "fields"],
  ]);
});
