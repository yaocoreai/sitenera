import assert from "node:assert/strict";
import test from "node:test";

import {
  assistantRetryDetails,
  finalizeAssistantTools,
  finishAssistantBrowserTool,
  finishAssistantStep,
  recordAssistantActionStart,
  startAssistantTool,
} from "../src/features/admin/assistant/assistant-tool-activity.ts";

const name = "admin_assistant_selection";
const step = {
  step: 1,
  finishReason: "tool-calls",
  text: "",
  calls: [{ name, key: "admin.assistant.selection", input: {}, output: { status: "page_changed" } }],
};

test("browser-only calls report their result without a model progress event", () => {
  const started = startAssistantTool([], name, "browser-1");
  assert.deepEqual(started.map((tool) => tool.status), ["running"]);
  assert.equal(started[0]?.browserTool, true);
  const finished = finishAssistantBrowserTool(started, "browser-1", "ok");
  assert.deepEqual(finished.map((tool) => tool.status), ["finished"]);
  const modelStarted = startAssistantTool(finished, name);
  assert.deepEqual(modelStarted.map((tool) => tool.status), ["finished"]);
});

test("a browser result remains local until Service accepts delivery", () => {
  const name = "admin_assistant_context";
  const started = startAssistantTool([], name, "browser-1", "service-1", "save");
  const output = { operationId: "operation", outcome: "saved" };
  const pending = finishAssistantBrowserTool(started, "browser-1", "ok", output, "pending");
  assert.equal(pending[0]?.status, "running");
  assert.equal(pending[0]?.browserStatus, "finished");
  assert.equal(pending[0]?.operationOutcome, "saved");
  const stopped = finalizeAssistantTools(pending);
  assert.equal(stopped[0]?.status, "unavailable");
  assert.equal(stopped[0]?.deliveryUnconfirmed, true);
  assert.equal(stopped[0]?.deliveryPending, undefined);
  assert.equal(stopped[0]?.browserStatus, "finished");
  assert.equal(stopped[0]?.operationOutcome, "saved");
  const unconfirmed = finishAssistantBrowserTool(pending, "browser-1", "ok", output, "unconfirmed");
  assert.equal(unconfirmed[0]?.status, "unavailable");
  assert.equal(unconfirmed[0]?.deliveryUnconfirmed, true);
  assert.equal(unconfirmed[0]?.browserStatus, "finished");
  const accepted = finishAssistantBrowserTool(pending, "browser-1", "ok", output, "accepted");
  assert.equal(accepted[0]?.status, "finished");
  assert.equal(accepted[0]?.deliveryUnconfirmed, undefined);
  assert.deepEqual(finalizeAssistantTools(accepted), accepted);
  const stepFinished = finishAssistantStep(unconfirmed, {
    ...step,
    calls: [{ name, key: "admin.assistant.context", toolCallId: "service-1", input: {}, output: { status: "ok" } }],
  });
  assert.equal(stepFinished[0]?.status, "finished");
  assert.equal(stepFinished[0]?.deliveryUnconfirmed, undefined);
  assert.equal(finishAssistantBrowserTool(stepFinished, "browser-1", "ok", output, "unconfirmed")[0]?.status, "finished");
  const acknowledgedBeforeHttpResponse = finishAssistantStep(pending, {
    ...step,
    calls: [{ name, key: "admin.assistant.context", toolCallId: "service-1", input: {}, output: { status: "ok" } }],
  });
  assert.equal(finalizeAssistantTools(acknowledgedBeforeHttpResponse)[0]?.deliveryUnconfirmed, undefined);
});

test("tool activity records draft application separately from durable changes", () => {
  const started = startAssistantTool([], "admin_assistant_context", "browser-1", "service-1", "registerAndApply");
  const finished = finishAssistantBrowserTool(started, "browser-1", "ok", {
    operationId: "operation", outcome: "no_changes", data: { applied: true },
  });
  assert.equal(finished[0]?.operationOutcome, "no_changes");
  assert.equal(finished[0]?.draftApplied, true);
});

test("model and browser events share one row per call, including repeated tools", () => {
  const first = startAssistantTool(startAssistantTool([], name), name, "browser-1");
  const second = startAssistantTool(startAssistantTool(first, name, "browser-2"), name);
  const resolved = finishAssistantStep(second, step);
  const browserFinished = finishAssistantBrowserTool(resolved, "browser-1", "ok");
  assert.deepEqual(browserFinished.map(({ browserCallId, status }) => [browserCallId, status]), [
    ["browser-1", "page_changed"],
    ["browser-2", "running"],
  ]);
  assert.equal(browserFinished[0]?.browserStatus, "finished");
});

test("parallel page calls keep their own results when browser work arrives in reverse order", () => {
  const name = "admin_assistant_context";
  let tools = startAssistantTool([], name, undefined, "read");
  tools = startAssistantTool(tools, name, undefined, "execute");
  tools = startAssistantTool(tools, name, "browser-execute", "execute", "openEditor");
  tools = startAssistantTool(tools, name, "browser-read", "read");
  tools = finishAssistantStep(tools, {
    ...step,
    calls: [
      { name, key: "admin.assistant.context", toolCallId: "read", input: {}, output: { status: "ok" } },
      { name, key: "admin.assistant.context", toolCallId: "execute", input: {}, output: { status: "invalid_args" } },
    ],
  });
  assert.deepEqual(tools.map(({ browserCallId, status }) => [browserCallId, status]), [
    ["browser-read", "finished"],
    ["browser-execute", "invalid_args"],
  ]);
  assert.equal(tools[1]?.action, "openEditor");
});

test("browser action classification survives the Service result and leaves rejected requests unclassified", () => {
  const name = "admin_assistant_context";
  let tools = startAssistantTool([], name, "browser-inspect", "inspect", "report.1.inspect");
  tools = startAssistantTool(tools, name, "browser-change", "change", "report.1.setDateRange");
  tools = startAssistantTool(tools, name, "browser-invalid", "invalid", "report.1.inspect");
  tools = recordAssistantActionStart(tools, "browser-inspect", "read");
  tools = recordAssistantActionStart(tools, "browser-change", "interface");
  tools = finishAssistantBrowserTool(tools, "browser-invalid", "invalid_args");
  tools = finishAssistantStep(tools, {
    ...step,
    calls: ["inspect", "change", "invalid"].map((toolCallId) => ({
      name, key: "admin.assistant.context", toolCallId, input: {}, output: { status: toolCallId === "invalid" ? "invalid_args" : "ok" },
    })),
  });
  assert.deepEqual(tools.map(({ pageEffect, status }) => [pageEffect, status]), [
    ["read", "finished"], ["interface", "finished"], [undefined, "invalid_args"],
  ]);
});

test("retry details distinguish browser outcomes, Service results and unfinished actions", () => {
  const actions = Array.from({ length: 15 }, (_, index) => ({
    name, action: `action.${index}`, status: "finished" as const, stepFinished: true,
  }));
  const details = assistantRetryDetails([
    ...actions,
    { name, action: "openEditor", status: "unavailable", stepFinished: true, browserStatus: "finished", pageEffect: "interface" },
    { name, action: "report.1.inspect", status: "finished", stepFinished: true, pageEffect: "read" },
    { name, action: "setDateRange", status: "running" },
  ]);
  assert.equal(details.omittedPageActionCount, 1);
  assert.equal(details.pageActions.length, 16);
  assert.deepEqual(details.pageActions.slice(-2), [
    { action: "openEditor", interfaceOnly: true, serviceStatus: "unavailable", browserStatus: "finished" },
    { action: "setDateRange" },
  ]);
});
